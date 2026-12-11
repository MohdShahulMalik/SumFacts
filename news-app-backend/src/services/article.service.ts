import { ArticleData, extract } from "@extractus/article-extractor";
import { load } from "cheerio";
import {
  httpsAgent,
  ARTICLE_CONCURRENCY,
  ARTICLE_EXTRACTION_TIMEOUT_MS,
  ARTICLE_EXTRACTION_RETRIES,
  MAX_ARTICLE_TEXT_CHARS,
} from "../config/app-config.js";
import { ExtractedArticle } from "../types.js";
import { logger } from "../logger.js";

// Many publishers 403 the extractor's default (node-fetch) User-Agent as a
// bot. A browser-like header set gets most of them through; the ones that
// still block are simply dropped from the batch.
const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

// Transient failures worth one more attempt: timeouts/aborts and 5xx.
// 4xx (bot-block 403, gone 404) will give the same answer on retry.
export function isRetryableExtractionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") return true;
  const statusMatch = /error code (\d{3})/.exec(message);
  if (statusMatch) {
    const status = Number(statusMatch[1]);
    return status >= 500;
  }
  return /aborted|timeout|timed out|fetch failed|network/i.test(message);
}

async function extractOneAttempt(url: string): Promise<ArticleData | null> {
  return extract(url, undefined, {
    agent: httpsAgent,
    headers: BROWSER_HEADERS,
    // The extractor has no timeout of its own; without this a single slow
    // or hung publisher stalls the entire batch (Promise.all waits for it).
    signal: AbortSignal.timeout(ARTICLE_EXTRACTION_TIMEOUT_MS),
  });
}

async function extractOne(url: string): Promise<ExtractedArticle | null> {
  let articleData: ArticleData | null = null;
  for (let attempt = 0; ; attempt++) {
    try {
      articleData = await extractOneAttempt(url);
      break;
    } catch (error) {
      if (attempt < ARTICLE_EXTRACTION_RETRIES && isRetryableExtractionError(error)) {
        logger.warn("Article extraction retrying after transient failure", {
          url,
          attempt: attempt + 1,
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      // one unreachable/paywalled article must not sink the whole batch
      logger.warn("Article extraction failed for url", {
        url,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  if (articleData?.content) {
    const text = load(articleData.content)
      .text()
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_ARTICLE_TEXT_CHARS);
    if (text) return { url, text };
  }

  // Fallback: readability rejected the body (short/blocked page) but the
  // extractor still salvaged a description. A 120+ char description plus
  // title is thin, but enough for Gemini to write a faithful bullet —
  // better than dropping the article entirely.
  const description = articleData?.description?.replace(/\s+/g, " ").trim();
  if (description && description.length >= 120) {
    const title = articleData?.title?.trim();
    const text = (title ? `${title}. ` : "") + description;
    logger.info("Article extraction used description fallback", { url });
    return { url, text: text.slice(0, MAX_ARTICLE_TEXT_CHARS) };
  }
  return null;
}

export async function extractArticleTexts(
  urls: string[],
): Promise<ExtractedArticle[]> {
  // Bounded worker pool, results kept in url order. Unbounded concurrency
  // against arbitrary publisher sites invites throttling/socket exhaustion;
  // sequential would multiply latency by the article count.
  const results: (ExtractedArticle | null)[] = new Array(urls.length).fill(null);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(ARTICLE_CONCURRENCY, urls.length) },
    async () => {
      while (next < urls.length) {
        const index = next++;
        results[index] = await extractOne(urls[index]);
      }
    },
  );
  await Promise.all(workers);

  const articles = results.filter(
    (article): article is ExtractedArticle => article !== null,
  );
  logger.info("Article extraction finished", {
    requested: urls.length,
    extracted: articles.length,
    failed: urls.length - articles.length,
  });
  return articles;
}
