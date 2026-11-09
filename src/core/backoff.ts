import { ConnectorError } from "../connectors/types.js";

export interface BackoffOptions {
  baseMs: number;
  capMs: number;
}

/** Full jitter: a uniform random delay in [0, min(cap, base * 2^attempt)]. `attempt` starts at 1. */
export function fullJitterDelay(attempt: number, opts: BackoffOptions, rand: () => number = Math.random): number {
  const ceiling = Math.min(opts.capMs, opts.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(rand() * ceiling);
}

/** A server-provided Retry-After is honoured exactly (bounded by the cap), otherwise full jitter applies. */
export function nextDelay(
  attempt: number,
  opts: BackoffOptions,
  retryAfterMs: number | undefined,
  rand: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    return Math.min(retryAfterMs, opts.capMs);
  }
  return fullJitterDelay(attempt, opts, rand);
}

export interface RetryOptions extends BackoffOptions {
  maxAttempts: number;
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
}

/** Retries only retryable ConnectorErrors; permanent errors and unknown errors are thrown immediately. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      if (!(e instanceof ConnectorError) || !e.retryable || attempt >= opts.maxAttempts) throw e;
      await sleep(nextDelay(attempt, opts, e.retryAfterMs, opts.rand));
    }
  }
}

/** Retry-After is delta-seconds or an IMF-fixdate; `Date.parse` alone is too lenient (it accepts "-5"), so the format is checked first. */
const HTTP_DATE = /^[A-Za-z]{3}, \d{1,2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const v = value.trim();
  if (/^\d{1,9}$/.test(v)) return Number(v) * 1000;
  if (!HTTP_DATE.test(v)) return undefined;
  const date = Date.parse(v);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
