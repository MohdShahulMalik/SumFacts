import { SummariesCache } from "../src/services/summaries-cache.js";

describe("SummariesCache", () => {
  it("retries cold empty results after 30 seconds instead of the positive TTL", async () => {
    let now = 0;
    const cache = new SummariesCache(() => now);
    let calls = 0;
    const produce = async () => {
      calls++;
      return { summarizedArticles: [], urls: [] };
    };
    await cache.getOrRevalidate("empty", 900_000, 3_600_000, produce);
    now = 29_999;
    await cache.getOrRevalidate("empty", 900_000, 3_600_000, produce);
    expect(calls).toBe(1);
    now = 30_001;
    await cache.getOrRevalidate("empty", 900_000, 3_600_000, produce);
    expect(calls).toBe(2);
  });

  it("keeps a positive stale result after an empty refresh without extending hard expiry", async () => {
    let now = 0;
    const cache = new SummariesCache(() => now);
    const good = { summarizedArticles: ["complete"], urls: ["url"] };
    await cache.getOrRevalidate("k", 100, 60_000, async () => good);
    now = 101;
    await cache.getOrRevalidate("k", 100, 60_000, async () => ({ summarizedArticles: [], urls: [] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cache.get("k")).toEqual(good);
    now = 60_001;
    expect(cache.get("k")).toBeUndefined();
  });

  it("dedupes concurrent producers for the same key", async () => {
    const cache = new SummariesCache();
    let calls = 0;
    const produce = async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { summarizedArticles: ["s"], urls: ["u"] };
    };

    const [a, b] = await Promise.all([
      cache.getOrProduce("general|2026-01-01|5", 60_000, produce),
      cache.getOrProduce("general|2026-01-01|5", 60_000, produce),
    ]);

    expect(calls).toBe(1);
    expect(a).toEqual({ summarizedArticles: ["s"], urls: ["u"] });
    expect(b).toBe(a);
  });

  it("serves cached results until the TTL expires", async () => {
    let now = 1_000;
    const cache = new SummariesCache(() => now);
    let calls = 0;
    const produce = async () => {
      calls++;
      return { summarizedArticles: [`s${calls}`], urls: ["u"] };
    };

    const first = await cache.getOrProduce("k", 100, produce);
    const second = await cache.getOrProduce("k", 100, produce);
    expect(second).toBe(first);
    expect(calls).toBe(1);

    now += 101;
    const third = await cache.getOrProduce("k", 100, produce);
    expect(third.summarizedArticles).toEqual(["s2"]);
    expect(calls).toBe(2);
  });

  it("does not cache failures and clears in-flight state", async () => {
    const cache = new SummariesCache();
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls === 1) throw new Error("boom");
      return { summarizedArticles: ["s"], urls: ["u"] };
    };

    await expectAsync(
      cache.getOrProduce("k", 60_000, flaky),
    ).toBeRejectedWithError("boom");

    const result = await cache.getOrProduce("k", 60_000, flaky);
    expect(result.summarizedArticles).toEqual(["s"]);
    expect(calls).toBe(2);
  });

  it("serves stale instantly while revalidating in the background", async () => {
    let now = 1_000;
    const cache = new SummariesCache(() => now);
    let calls = 0;
    let releaseRefresh!: () => void;
    const produce = async () => {
      calls++;
      if (calls === 2) {
        await new Promise<void>((resolve) => {
          releaseRefresh = resolve;
        });
      }
      return { summarizedArticles: [`s${calls}`], urls: ["u"] };
    };

    const first = await cache.getOrRevalidate("k", 100, 1_000, produce);
    expect(first.summarizedArticles).toEqual(["s1"]);

    // Fresh window: no regeneration.
    now += 50;
    expect(
      (await cache.getOrRevalidate("k", 100, 1_000, produce)).summarizedArticles,
    ).toEqual(["s1"]);
    expect(calls).toBe(1);

    // Stale window: stale value returned without waiting for the refresh,
    // and the refresh runs exactly once despite concurrent callers.
    now += 100;
    const [stale1, stale2] = await Promise.all([
      cache.getOrRevalidate("k", 100, 1_000, produce),
      cache.getOrRevalidate("k", 100, 1_000, produce),
    ]);
    expect(stale1.summarizedArticles).toEqual(["s1"]);
    expect(stale2.summarizedArticles).toEqual(["s1"]);
    expect(calls).toBe(2);

    releaseRefresh();
    // Let the background refresh settle into the cache.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      (await cache.getOrRevalidate("k", 100, 1_000, produce)).summarizedArticles,
    ).toEqual(["s2"]);
    expect(calls).toBe(2);
  });

  it("waits for regeneration past the stale window", async () => {
    let now = 1_000;
    const cache = new SummariesCache(() => now);
    let calls = 0;
    const produce = async () => {
      calls++;
      return { summarizedArticles: [`s${calls}`], urls: ["u"] };
    };

    await cache.getOrRevalidate("k", 100, 1_000, produce);
    now += 1_001;
    const result = await cache.getOrRevalidate("k", 100, 1_000, produce);
    expect(result.summarizedArticles).toEqual(["s2"]);
  });
});
