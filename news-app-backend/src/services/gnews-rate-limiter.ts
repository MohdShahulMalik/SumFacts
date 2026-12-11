import axios from "axios";

// Serializes GNews calls, with minIntervalMs between one call settling
// and the next starting.
//
// Anchoring the interval to *completion*, not dispatch, is what makes
// this safe against GNews' 1-request/second limit (enforced on arrival
// times): a first request delayed by DNS/TLS arrives late, while a second
// on a warm keep-alive socket arrives almost instantly — so dispatch
// spacing alone can still bunch arrivals <1s apart and earn a 429.
// Response-anchoring guarantees arrival spacing: the next request cannot
// arrive until at least minIntervalMs after the previous one finished
// (and therefore arrived).
export class GNewsRateLimiter {
  private queue: Promise<void> = Promise.resolve();
  private lastEndMs = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly minIntervalMs: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  run<T>(call: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const waitMs = this.lastEndMs + this.minIntervalMs - this.now();
      if (waitMs > 0) {
        await this.sleep(waitMs);
      }
      try {
        return await call();
      } finally {
        // Even a failed (e.g. 429) call arrived at GNews, so it anchors
        // the interval for the next dispatch just the same.
        this.lastEndMs = this.now();
      }
    });
    // Keep the chain alive past failures without swallowing the caller's
    // rejection, and without leaking unhandled rejections from the chain.
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isRateLimitError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 429;
}

// Delay before retrying a 429: honour Retry-After when present (delta
// seconds or an HTTP date), otherwise exponential backoff from baseMs.
// Clamped to [0, maxMs].
export function retryDelayMs(
  error: unknown,
  attempt: number,
  baseMs: number,
  maxMs: number,
  now: number = Date.now(),
): number {
  const header = axios.isAxiosError(error)
    ? error.response?.headers?.["retry-after"]
    : undefined;
  const headerValue = Array.isArray(header) ? header[0] : header;
  if (headerValue !== undefined) {
    const seconds = Number(headerValue);
    if (Number.isFinite(seconds)) {
      return Math.min(Math.max(seconds * 1_000, 0), maxMs);
    }
    const dateMs = Date.parse(headerValue);
    if (Number.isFinite(dateMs)) {
      return Math.min(Math.max(dateMs - now, 0), maxMs);
    }
  }
  return Math.min(baseMs * 2 ** attempt, maxMs);
}
