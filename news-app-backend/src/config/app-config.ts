import dotenv from "dotenv";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { Agent } from "https";
import tls from "tls";

dotenv.config();
dayjs.extend(utc);
dayjs.extend(timezone);

// Fallback to 5000 when PORT is unset (e.g. running outside Docker/Render).
const parsedPort = parseInt(process.env.PORT ?? "", 10);
export const PORT: number = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 5000;

// keepAlive reuses TLS connections to GNews/Gemini instead of paying a fresh
// handshake (and DNS lookup) on every request.
export const httpsAgent = new Agent({
  family: 4,
  ciphers: tls.DEFAULT_CIPHERS,
  keepAlive: true,
  maxSockets: 32,
  maxFreeSockets: 8,
});

// Extraction is the straggler-prone stage (arbitrary publisher sites, no
// built-in timeout in the extractor), so bound each article and the number
// of concurrent fetches. One slow site must not stall the whole batch.
export const ARTICLE_EXTRACTION_TIMEOUT_MS = 12_000;
// One retry absorbs transient publisher hiccups (timeouts, 5xx). 403s are
// not retried: with browser headers they are bot-blocks, and re-asking
// immediately just earns the same answer.
export const ARTICLE_EXTRACTION_RETRIES = 1;
export const ARTICLE_CONCURRENCY = 5;
// Full article text beyond this adds Gemini input-processing latency without
// improving a few-bullet summary.
export const MAX_ARTICLE_TEXT_CHARS = 12_000;

// GNews free keys allow ~1 request/sec. Serialize the GNews calls
// themselves (spaced this far apart, margin included) so parallel
// page/data requests don't earn 429s, without serializing the rest of
// the pipeline. A 429 that still slips through (e.g. another process
// sharing the key) is retried with exponential backoff / Retry-After.
export const GNEWS_MIN_INTERVAL_MS = 1_250;
export const GNEWS_MAX_RETRIES = 3;
export const GNEWS_RETRY_BASE_DELAY_MS = 1_000;
export const GNEWS_RETRY_MAX_DELAY_MS = 30_000;

// In-memory summary cache TTLs. Past days never change. Today is not stored
// in SurrealDB (its story set evolves): GNews top-headlines are picked from
// Google News rankings, most-recent-first, and today's window grows toward
// "now" all day, so the list legitimately drifts intraday. Today therefore
// uses stale-while-revalidate — fresh for a few minutes, then served stale
// instantly while one background refresh runs; only past the stale window
// (e.g. repeated refresh failures) does a request wait for regeneration.
// This bounds staleness to ~the fresh window in the normal case without
// re-running GNews + extraction + Gemini on every visit.
export const TODAY_SUMMARIES_FRESH_TTL_MS = 15 * 60_000;
export const TODAY_SUMMARIES_STALE_TTL_MS = 60 * 60_000;
export const PAST_SUMMARIES_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;

// GNews-supported news categories, used to validate user input before it is
// interpolated into the outbound GNews request.
export const NEWS_CATEGORIES = [
  "general",
  "world",
  "nation",
  "business",
  "technology",
  "sports",
  "science",
  "health",
] as const;

// Keeps a single request from triggering an arbitrarily expensive
// GNews + Gemini run.
export const MAX_NUM_NEWS = 10;

// Upper bound for the fact-check claim length, in characters.
export const MAX_FACT_CHECK_LENGTH = 10_000;
