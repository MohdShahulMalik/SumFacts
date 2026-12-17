import { logger } from "../logger.js";
import type { SummariesResult } from "../types.js";
import { isValidSummaryBatch } from "./summary-format.js";

type CacheEntry = {
  value: SummariesResult;
  // Serve without refreshing until this time.
  freshUntil: number;
  // Serve (while refreshing in the background) until this time.
  staleUntil: number;
};

// In-memory cache + in-flight deduping for generated summaries.
//
// On a cold cache every concurrent request for the same
// (category, day, numNews) used to run the full GNews -> extraction ->
// Gemini pipeline independently. Now the first request produces the result
// and concurrent duplicates await the same promise.
//
// Past days are immutable, so they use a plain long TTL. Today is different:
// GNews top-headlines are selected from Google News rankings and returned
// most-recent-first, and today's query window grows toward "now" all day, so
// the story set legitimately drifts intraday. Today therefore uses
// stale-while-revalidate: fresh for a few minutes, then served stale
// instantly while a single background refresh runs, and only beyond the
// stale window does a request wait for regeneration. It is never persisted
// to SurrealDB, which would freeze an early snapshot for the whole day.
export class SummariesCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<SummariesResult>>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 128,
  ) {}

  private liveEntry(key: string): CacheEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.staleUntil <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  get(key: string): SummariesResult | undefined {
    return this.liveEntry(key)?.value;
  }

  set(key: string, value: SummariesResult, ttlMs: number): void {
    if (!isValidSummaryBatch(value.summarizedArticles, value.urls)) return;
    this.setWithWindows(key, value, ttlMs, ttlMs);
  }

  private setWithWindows(
    key: string,
    value: SummariesResult,
    freshMs: number,
    staleMs: number,
  ): void {
    if (value.summarizedArticles.length === 0) {
      const existing = this.liveEntry(key);
      if (existing?.value.summarizedArticles.length) {
        // Keep the positive result, but throttle another empty refresh.
        existing.freshUntil = Math.min(this.now() + 30_000, existing.staleUntil);
        return;
      }
      freshMs = Math.min(freshMs, 30_000);
      staleMs = Math.min(staleMs, 30_000);
    }
    // Map preserves insertion order: evict oldest first past the cap.
    if (!this.entries.has(key) && this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    const now = this.now();
    this.entries.set(key, {
      value,
      freshUntil: now + freshMs,
      staleUntil: now + staleMs,
    });
  }

  private produceAndCache(
    key: string,
    freshMs: number,
    staleMs: number,
    produce: () => Promise<SummariesResult>,
  ): Promise<SummariesResult> {
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const promise = produce()
      .then((value) => {
        if (!isValidSummaryBatch(value.summarizedArticles, value.urls)) {
          throw new Error("Invalid summaries result");
        }
        this.setWithWindows(key, value, freshMs, staleMs);
        return value;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, promise);
    return promise;
  }

  async getOrProduce(
    key: string,
    ttlMs: number,
    produce: () => Promise<SummariesResult>,
  ): Promise<SummariesResult> {
    const entry = this.liveEntry(key);
    // Plain TTL semantics: anything past freshUntil (= staleUntil here)
    // regenerates.
    if (entry && entry.freshUntil > this.now()) return entry.value;
    return this.produceAndCache(key, ttlMs, ttlMs, produce);
  }

  async getOrRevalidate(
    key: string,
    freshMs: number,
    staleMs: number,
    produce: () => Promise<SummariesResult>,
  ): Promise<SummariesResult> {
    const entry = this.liveEntry(key);
    if (entry) {
      if (entry.freshUntil > this.now()) return entry.value;
      // Stale but usable: refresh once in the background (deduped via
      // inFlight), serve the stale value now. A failed refresh keeps the
      // stale entry until staleUntil.
      this.produceAndCache(key, freshMs, staleMs, produce).catch((error) => {
        logger.warn("Background summaries refresh failed; serving stale", {
          key,
          reason: error instanceof Error ? error.message : String(error),
        });
      });
      return entry.value;
    }
    return this.produceAndCache(key, freshMs, staleMs, produce);
  }
}
