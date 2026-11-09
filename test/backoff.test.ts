import { describe, expect, it } from "vitest";
import { fullJitterDelay, nextDelay, parseRetryAfter, withRetry } from "../src/core/backoff.js";
import { ConnectorError } from "../src/connectors/types.js";

const opts = { baseMs: 1000, capMs: 30_000 };

describe("fullJitterDelay", () => {
  it("is uniform in [0, base * 2^(attempt-1)] and capped", () => {
    expect(fullJitterDelay(1, opts, () => 0)).toBe(0);
    expect(fullJitterDelay(1, opts, () => 0.999999)).toBe(999);
    expect(fullJitterDelay(3, opts, () => 0.5)).toBe(2000);
    expect(fullJitterDelay(20, opts, () => 0.999999)).toBe(29_999);
  });

  it("never exceeds the ceiling for any random value", () => {
    for (let attempt = 1; attempt <= 12; attempt++) {
      const ceiling = Math.min(opts.capMs, opts.baseMs * 2 ** (attempt - 1));
      for (const r of [0, 0.25, 0.5, 0.75, 0.999999]) expect(fullJitterDelay(attempt, opts, () => r)).toBeLessThanOrEqual(ceiling);
    }
  });
});

describe("nextDelay", () => {
  it("honours Retry-After exactly, bounded by the cap", () => {
    expect(nextDelay(1, opts, 12_000, () => 0.5)).toBe(12_000);
    expect(nextDelay(1, opts, 600_000, () => 0.5)).toBe(30_000);
    expect(nextDelay(1, opts, 0, () => 0.5)).toBe(0);
  });

  it("falls back to jitter when Retry-After is missing or invalid", () => {
    expect(nextDelay(2, opts, undefined, () => 0.5)).toBe(1000);
    expect(nextDelay(2, opts, Number.NaN, () => 0.5)).toBe(1000);
    expect(nextDelay(2, opts, -5, () => 0.5)).toBe(1000);
  });
});

describe("withRetry", () => {
  const sleeps: number[] = [];
  const base = { ...opts, maxAttempts: 4, rand: () => 0.5, sleep: async (ms: number) => void sleeps.push(ms) };

  it("retries retryable errors with growing jittered delays, then succeeds", async () => {
    sleeps.length = 0;
    let calls = 0;
    const result = await withRetry(async () => {
      if (++calls < 3) throw new ConnectorError("transient", true);
      return "ok";
    }, base);
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it("uses Retry-After from the error", async () => {
    sleeps.length = 0;
    let calls = 0;
    await withRetry(async () => {
      if (++calls < 2) throw new ConnectorError("limited", true, 7000);
      return 1;
    }, base);
    expect(sleeps).toEqual([7000]);
  });

  it("does not retry permanent errors or unknown errors", async () => {
    sleeps.length = 0;
    let calls = 0;
    await expect(withRetry(async () => (calls++, Promise.reject(new ConnectorError("bad", false, undefined, "invalid_grant"))), base)).rejects.toMatchObject({ code: "invalid_grant" });
    await expect(withRetry(async () => (calls++, Promise.reject(new Error("boom"))), base)).rejects.toThrow("boom");
    expect(calls).toBe(2);
    expect(sleeps).toEqual([]);
  });

  it("stops after maxAttempts and rethrows the last error", async () => {
    sleeps.length = 0;
    let calls = 0;
    await expect(withRetry(async () => (calls++, Promise.reject(new ConnectorError("down", true))), base)).rejects.toThrow("down");
    expect(calls).toBe(4);
    expect(sleeps).toHaveLength(3);
  });
});

describe("parseRetryAfter", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  it("parses delta-seconds and HTTP dates", () => {
    expect(parseRetryAfter("30", now)).toBe(30_000);
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:01:00 GMT", now)).toBe(60_000);
    expect(parseRetryAfter("Wed, 31 Dec 2025 23:00:00 GMT", now)).toBe(0);
  });
  it("returns undefined for missing or garbage values", () => {
    for (const v of [null, "", "  ", "soon", "-5", "1e3"]) expect(parseRetryAfter(v, now)).toBeUndefined();
  });
});
