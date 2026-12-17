import express, {
  Express,
  Response,
  Request,
  RequestHandler,
  NextFunction,
  Router,
} from "express";
import path from "path";
import dayjs, { Dayjs } from "dayjs";
import type {
  NewsCategoryParam,
  SummarizedArticles,
  ErrorResponse,
  NewsDay,
  ArticleUrls,
  Claim,
  FactCheckResponse,
} from "./types.js";
import { addSummaries, getSummaries } from "./database.js";
import {
  SummariesCache,
  SummariesResult,
} from "./services/summaries-cache.js";
import { fetchArticleUrls } from "./services/gnews.service.js";
import { extractArticleTexts } from "./services/article.service.js";
import { isCompleteSummary, summarizeArticles } from "./services/gemini.service.js";
import { factCheckClaim, FactCheckError } from "./services/fact-check.service.js";
import {
  NEWS_CATEGORIES,
  MAX_NUM_NEWS,
  MAX_FACT_CHECK_LENGTH,
  TODAY_SUMMARIES_FRESH_TTL_MS,
  TODAY_SUMMARIES_STALE_TTL_MS,
  PAST_SUMMARIES_CACHE_TTL_MS,
} from "./config/app-config.js";
import { logger } from "./logger.js";

const app: Express = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

// Access log: one line per request with method, path, status, and duration.
// Registered before the routes so it captures everything they emit.
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    const context = {
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Math.round(durationMs),
    };
    if (res.statusCode >= 500) {
      logger.error("request failed", undefined, context);
    } else if (res.statusCode >= 400) {
      logger.warn("request rejected", context);
    } else {
      logger.info("request completed", context);
    }
  });
  next();
});

// Small in-memory sliding-window rate limiter. The endpoints below fan out to
// paid GNews and Gemini calls, so they must not be freely spammable. It has no
// hop-away storage: sufficient for the single-instance deployment this project
// targets.
const buckets = new Map<string, number[]>();

function rateLimit(windowMs: number, max: number): RequestHandler {
  return (req, res, next) => {
    const now = Date.now();
    const ip = req.ip ?? "unknown";
    const hits = (buckets.get(ip) ?? []).filter(
      (stamp) => stamp > now - windowMs,
    );
    if (hits.length >= max) {
      res.status(429).json({ error: "Too many requests, try again later" });
      return;
    }
    hits.push(now);
    buckets.set(ip, hits);
    next();
  };
}

app.use("/news-summaries", rateLimit(60_000, 30));
app.use("/fact-check", rateLimit(60_000, 10));

const newsSummariesRouter: Router = Router();

// Memory cache + in-flight deduping: cold-cache duplicates (page reloads,
// parallel previous/current-day tabs) share one pipeline run. Past days use
// a plain TTL; today (never persisted to SurrealDB, since its Google
// News-ranking-based story list drifts intraday) uses
// stale-while-revalidate.
const summariesCache = new SummariesCache();

newsSummariesRouter.post(
  "/:category",
  async (
    req: Request<
      NewsCategoryParam,
      SummarizedArticles | ErrorResponse,
      NewsDay,
      null
    >,
    res: Response,
  ) => {
    const { day, numNews }: NewsDay = req.body;
    // Tolerate clients that prefix the category with a stray ":"
    // (older links used /news-summaries/:general).
    const category: string = req.params.category.replace(/^:+/, "");
    if (!category) {
      res.status(400).json({ error: "A category is required in the request path" });
      return;
    }
    if (!NEWS_CATEGORIES.includes(category as never)) {
      res
        .status(400)
        .json({ error: `Category must be one of: ${NEWS_CATEGORIES.join(", ")}` });
      return;
    }
    if (!day) {
      res
        .status(400)
        .json({ error: "A day field (ISO date string) is required in the body" });
      return;
    }
    const dayjsDay: Dayjs = dayjs(day);
    if (!dayjsDay.isValid() || dayjsDay.isAfter(dayjs(), "day")) {
      res.status(400).json({ error: "The chosen date is invalid or in the future" });
      return;
    }
    if (
      typeof numNews !== "number" ||
      !Number.isInteger(numNews) ||
      numNews < 1 ||
      numNews > MAX_NUM_NEWS
    ) {
      res
        .status(400)
        .json({ error: `numNews must be an integer from 1 to ${MAX_NUM_NEWS}` });
      return;
    }

    const requestContext = { category, day, numNews };
    const isToday = dayjsDay.isSame(dayjs(), "day");
    const cacheKey = `${category}|${dayjsDay.format("YYYY-MM-DD")}|${numNews}`;

    // No bare cache.get() fast path here: for today, a stale entry must
    // trigger a background revalidation (getOrRevalidate) instead of being
    // served forever until hard expiry.
    const produce = async (): Promise<SummariesResult> => {
      // One DB read (previously: existence check selecting the whole
      // record, then a second select to actually read it). Today's
      // summaries are never persisted, so skip the read entirely.
      if (!isToday) {
        const newsRecord = await getSummaries(dayjsDay, category, numNews);
        if (newsRecord && Array.isArray(newsRecord.summaries) &&
            Array.isArray(newsRecord.urls) && newsRecord.summaries.length > 0 &&
            newsRecord.summaries.length === newsRecord.urls.length &&
            newsRecord.summaries.every(isCompleteSummary)) {
          logger.info("Serving persisted summaries", {
            ...requestContext,
            count: newsRecord.summaries.length,
          });
          return {
            summarizedArticles: newsRecord.summaries,
            urls: newsRecord.urls,
          } satisfies SummariesResult;
        }
        if (newsRecord) logger.warn("Regenerating incomplete cached summaries", requestContext);
      }

      const fetchedUrls: ArticleUrls = await fetchArticleUrls(
        dayjsDay,
        category,
        numNews,
      );
      if (fetchedUrls.length === 0) {
        // Legitimate empty result, not a failure: e.g. today's window on
        // the free plan is empty for ~12h after midnight (article delay).
        // Return empty so the client shows its no-articles state instead
        // of an error.
        logger.warn("GNews returned no articles; serving empty result", {
          ...requestContext,
        });
        return { summarizedArticles: [], urls: [] };
      }
      const articles = await extractArticleTexts(fetchedUrls);
      if (articles.length === 0) {
        throw new Error("failed to extract articles");
      }

      const summarized = await summarizeArticles(articles);
      // Keep summaries aligned with the urls they actually came from;
      // articles that failed extraction/summarization are dropped.
      const summariesResult: SummariesResult = {
        summarizedArticles: summarized.map((s) => s.summary),
        urls: summarized.map((s) => s.url),
      };
      logger.info("Summarized articles", {
        ...requestContext,
        articleCount: articles.length,
        summaryCount: summarized.length,
      });
      if (!isToday) {
        // Persist off the response path; addSummaries logs its own
        // failures instead of throwing.
        void addSummaries(
          dayjsDay,
          summariesResult.summarizedArticles,
          summariesResult.urls,
          category,
          numNews,
        );
      }
      return summariesResult;
    };

    try {
      // Past days never change: plain TTL. Today drifts intraday (see
      // TODAY_SUMMARIES_* constants): stale-while-revalidate.
      const result: SummariesResult = isToday
        ? await summariesCache.getOrRevalidate(
            cacheKey,
            TODAY_SUMMARIES_FRESH_TTL_MS,
            TODAY_SUMMARIES_STALE_TTL_MS,
            produce,
          )
        : await summariesCache.getOrProduce(
            cacheKey,
            PAST_SUMMARIES_CACHE_TTL_MS,
            produce,
          );
      res.json(result);
    } catch (error) {
      logger.error("Failed to produce summaries", error, requestContext);
      res
        .status(500)
        .json({
          error: error instanceof Error ? error.message : "Failed to produce summaries",
        });
      return;
    }
  },
);

const factCheckRouter: Router = Router();

factCheckRouter.post(
  "/",
  async (
    req: Request<Record<string, string>, FactCheckResponse | ErrorResponse, Claim>,
    res: Response,
  ) => {
    const { claim } = req.body ?? {};
    if (typeof claim !== "string" || claim.trim().length === 0) {
      res.status(400).json({ error: "A non-empty claim field is required" });
      return;
    }
    if (claim.length > MAX_FACT_CHECK_LENGTH) {
      res.status(413).json({
        error: `The claim exceeds the maximum length of ${MAX_FACT_CHECK_LENGTH} characters`,
      });
      return;
    }
    try {
      const { assessment, searchHtml, references, referenceTitles } =
        await factCheckClaim(claim.trim());
      res.json({ assessment, searchHtml, references, referenceTitles });
    } catch (error) {
      const failure = error instanceof FactCheckError ? error : new FactCheckError("FACT_CHECK_FAILED", 500);
      logger.error("Failed to fact-check the claim", failure);
      res.status(failure.status).json({ error: "Failed to fact-check the claim", code: failure.code });
    }
  },
);

app.use("/news-summaries", newsSummariesRouter);
app.use("/fact-check", factCheckRouter);

// Catch-all error handler: async route handlers that throw end up here
// instead of in Express's silent default 500. Log path + stack so the
// failure is visible in the deployment logs.
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  logger.error("Unhandled error in request handler", err, {
    method: req.method,
    path: req.originalUrl,
  });
  if (res.headersSent) return;
  res.status(500).json({ error: "Internal server error" });
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

// Serve the built frontend (single-service deployment: API and UI share one origin)
const frontendDist = path.resolve(process.cwd(), "frontend-dist");
app.use(express.static(frontendDist));
app.use((req, res, next: NextFunction) => {
  if (req.method === "GET" && !req.path.startsWith("/news-summaries")) {
    res.sendFile(path.join(frontendDist, "index.html"));
    return;
  }
  next();
});

export default app;
