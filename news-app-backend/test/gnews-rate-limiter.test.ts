import { AxiosError } from "axios";
import {
  GNewsRateLimiter,
  isRateLimitError,
  retryDelayMs,
} from "../src/services/gnews-rate-limiter.js";

// Fake clock: sleep() records the wait and jumps time forward, so start
// times are asserted exactly without real timers.
function fakeClock() {
  let now = 0;
  const waits: number[] = [];
  return {
    waits,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    sleep: async (ms: number) => {
      waits.push(ms);
      now += ms;
    },
  };
}

describe("GNewsRateLimiter", () => {
  it("spaces concurrent call starts by the minimum interval", async () => {
    const clock = fakeClock();
    const limiter = new GNewsRateLimiter(1_250, clock.now, clock.sleep);
    const starts: number[] = [];
    const call = async () => {
      starts.push(clock.now());
      return starts.length;
    };

    const results = await Promise.all([
      limiter.run(call),
      limiter.run(call),
      limiter.run(call),
    ]);

    expect(results).toEqual([1, 2, 3]);
    expect(starts).toEqual([0, 1_250, 2_500]);
  });

  it("does not start the next call until a slow call settles, plus the interval", async () => {
    const clock = fakeClock();
    const limiter = new GNewsRateLimiter(1_250, clock.now, clock.sleep);
    const starts: number[] = [];

    const slow = limiter.run(async () => {
      starts.push(clock.now());
      clock.advance(5_000);
      return "slow";
    });
    const next = limiter.run(async () => {
      starts.push(clock.now());
      return "next";
    });

    expect(await Promise.all([slow, next])).toEqual(["slow", "next"]);
    // Interval is anchored to completion: 5_000 (settled) + 1_250.
    expect(starts).toEqual([0, 6_250]);
    expect(clock.waits).toEqual([1_250]);
  });

  it("spaces arrivals, not just dispatches, when the first request arrives late", async () => {
    const clock = fakeClock();
    const limiter = new GNewsRateLimiter(1_250, clock.now, clock.sleep);
    const starts: number[] = [];

    // First call dispatched at t=0 but spends 800ms in DNS/TLS before
    // arriving at GNews, then 100ms in flight. Dispatch-anchored spacing
    // would start the second call at 1_250 — only ~450ms after the first
    // actually arrived (the 429 seen in production). Completion anchoring
    // starts it at 900 + 1_250 = 2_150, i.e. 1_350ms after first arrival.
    const first = limiter.run(async () => {
      starts.push(clock.now());
      clock.advance(900);
      return "first";
    });
    const second = limiter.run(async () => {
      starts.push(clock.now());
      return "second";
    });

    expect(await Promise.all([first, second])).toEqual(["first", "second"]);
    expect(starts).toEqual([0, 2_150]);
  });

  it("holds spacing with real timers when calls take real time", async () => {
    const limiter = new GNewsRateLimiter(150);
    const starts: number[] = [];
    const ends: number[] = [];
    const call = async () => {
      starts.push(Date.now());
      await new Promise((resolve) => setTimeout(resolve, 100));
      ends.push(Date.now());
    };

    await Promise.all([limiter.run(call), limiter.run(call), limiter.run(call)]);

    // Small tolerance: real timers/OS scheduling jitter, never early by
    // more than a few ms.
    expect(starts[1] - ends[0]).toBeGreaterThanOrEqual(140);
    expect(starts[2] - ends[1]).toBeGreaterThanOrEqual(140);
  });

  it("keeps the queue alive after a rejected call", async () => {
    const clock = fakeClock();
    const limiter = new GNewsRateLimiter(1_250, clock.now, clock.sleep);
    const starts: number[] = [];

    const failing = limiter.run(async () => {
      starts.push(clock.now());
      throw new Error("boom");
    });
    const next = limiter.run(async () => {
      starts.push(clock.now());
      return "ok";
    });

    await expectAsync(failing).toBeRejectedWithError("boom");
    expect(await next).toBe("ok");
    expect(starts).toEqual([0, 1_250]);
  });
});

describe("429 retry helpers", () => {
  const rateLimited = (headers: Record<string, string> = {}) =>
    new AxiosError("rate limited", "ERR_BAD_REQUEST", undefined, undefined, {
      status: 429,
      statusText: "Too Many Requests",
      headers,
      config: { headers: {} },
      data: { errors: ["too many requests"] },
    } as never);

  it("recognises only axios 429s as rate-limit errors", () => {
    expect(isRateLimitError(rateLimited())).toBeTrue();
    expect(isRateLimitError(new Error("boom"))).toBeFalse();
    expect(
      isRateLimitError(
        new AxiosError("forbidden", "ERR_BAD_REQUEST", undefined, undefined, {
          status: 403,
          statusText: "Forbidden",
          headers: {},
          config: { headers: {} },
          data: {},
        } as never),
      ),
    ).toBeFalse();
  });

  it("backs off exponentially when no Retry-After is given", () => {
    const error = rateLimited();
    expect(retryDelayMs(error, 0, 1_000, 30_000)).toBe(1_000);
    expect(retryDelayMs(error, 1, 1_000, 30_000)).toBe(2_000);
    expect(retryDelayMs(error, 2, 1_000, 30_000)).toBe(4_000);
    expect(retryDelayMs(error, 9, 1_000, 30_000)).toBe(30_000);
  });

  it("honours Retry-After seconds and HTTP dates, clamped to the max", () => {
    expect(retryDelayMs(rateLimited({ "retry-after": "2" }), 0, 1_000, 30_000)).toBe(2_000);
    expect(retryDelayMs(rateLimited({ "retry-after": "120" }), 0, 1_000, 30_000)).toBe(30_000);
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(
      retryDelayMs(rateLimited({ "retry-after": "Thu, 01 Jan 2026 00:00:03 GMT" }), 0, 1_000, 30_000, now),
    ).toBe(3_000);
  });
});
