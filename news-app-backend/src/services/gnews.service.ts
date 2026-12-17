import axios from "axios";
import { Dayjs } from "dayjs";
import { newsDay, newsWindow } from "./news-window.js";
import { fetchPublisherUrls } from "./publisher-feeds.js";
import { ArticleUrls } from "../types.js";
import {
  httpsAgent,
  GNEWS_MIN_INTERVAL_MS,
  GNEWS_MAX_RETRIES,
  GNEWS_RETRY_BASE_DELAY_MS,
  GNEWS_RETRY_MAX_DELAY_MS,
} from "../config/app-config.js";
import { logger } from "../logger.js";
import { describeHttpError } from "../http-error.js";
import {
  GNewsRateLimiter,
  isRateLimitError,
  retryDelayMs,
  sleep,
} from "./gnews-rate-limiter.js";

// One limiter per process: every GNews attempt (including retries) goes
// through it, so starts stay >= GNEWS_MIN_INTERVAL_MS apart even when
// callers run in parallel. The rest of each caller's pipeline (article
// extraction, Gemini) still runs concurrently.
const gnewsLimiter = new GNewsRateLimiter(GNEWS_MIN_INTERVAL_MS);

const discoveryCache = new Map<string, { urls: ArticleUrls; until: number }>();
const pendingDiscovery = new Map<string, Promise<ArticleUrls>>();

export async function fetchArticleUrls(
  day: Dayjs, category: string, numNews: number,
): Promise<ArticleUrls> {
  const key = `${category}|${newsDay(day)}`;
  const cached = discoveryCache.get(key);
  if (cached && cached.until > Date.now()) return cached.urls.slice(0, numNews);
  let pending = pendingDiscovery.get(key);
  if (!pending) {
    pending = discoverArticleUrls(day, category, 10).then((urls) => {
      if (discoveryCache.size >= 128) discoveryCache.delete(discoveryCache.keys().next().value!);
      discoveryCache.set(key, { urls, until: Date.now() + (urls.length ? 300_000 : 30_000) });
      return urls;
    }).finally(() => pendingDiscovery.delete(key));
    pendingDiscovery.set(key, pending);
  }
  return (await pending).slice(0, numNews);
}

async function discoverArticleUrls(
  dayjsDay: Dayjs,
  category: string,
  numNews: number,
): Promise<ArticleUrls> {
  const urls: ArticleUrls = [];

  const { from: utcStartDate, to: utcEndDate } = newsWindow(dayjsDay);

  let response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await gnewsLimiter.run(() =>
        axios.get("https://gnews.io/api/v4/top-headlines", {
          params: {
            category,
            lang: "en",
            country: "in",
            max: numNews,
            from: utcStartDate,
            to: utcEndDate,
            apikey: process.env.GNEWS_API_KEY,
          },
          httpsAgent,
          timeout: 15_000,
        }),
      );
      break;
    } catch (error) {
      // Only 429 is retryable; other statuses (400/401/403 quota, 5xx
      // upstream errors) fail fast instead of burning quota on retries.
      if (!isRateLimitError(error) || attempt >= GNEWS_MAX_RETRIES) {
        throw new Error(`GNews request failed: ${describeHttpError(error)}`);
      }
      const delayMs = retryDelayMs(
        error,
        attempt,
        GNEWS_RETRY_BASE_DELAY_MS,
        GNEWS_RETRY_MAX_DELAY_MS,
      );
      logger.warn("GNews rate limited (429); retrying after backoff", {
        category,
        attempt: attempt + 1,
        maxRetries: GNEWS_MAX_RETRIES,
        delayMs,
      });
      await sleep(delayMs);
    }
  }

  const articles = response.data?.articles;
  if (!Array.isArray(articles)) {
    logger.error("GNews response missing articles array", undefined, {
      category,
      status: response.status,
      keys: response.data ? Object.keys(response.data) : [],
    });
    throw new Error("GNews response did not include an articles array");
  }

  for (const article of articles) {
    const published = Date.parse(article?.publishedAt);
    if (article && typeof article.url === "string" &&
        Number.isFinite(published) && published >= Date.parse(utcStartDate) &&
        published <= Date.parse(utcEndDate)) {
      urls.push(article.url);
    } else {
      logger.warn("Skipped a GNews article with missing URL or invalid publication date", { category });
    }
  }

  logger.info("Fetched article urls from GNews", {
    category,
    requested: numNews,
    received: articles.length,
    usable: urls.length,
    totalAvailable: response.data?.totalArticles,
    status: response.status,
    from: utcStartDate,
    to: utcEndDate,
  });

  if (urls.length < numNews) {
    const fallback = await fetchPublisherUrls(dayjsDay, category, numNews);
    urls.push(...fallback.filter((url) => !urls.includes(url)));
  }
  return urls.slice(0, numNews);
}
