import { ConnectorError, type Connector } from "../connectors/types.js";
import { withRetry, type BackoffOptions } from "../core/backoff.js";
import { validateEvent, type CanonicalEvent } from "../core/event.js";
import { upsertEvents } from "../db/events.js";
import { acquireLease, getSyncState, recordFailure, recordSuccess, saveCursor } from "../db/sync-state.js";

export const LEASE_TTL_MS = 10 * 60_000;
export const MAX_PAGES_PER_RUN = 20;
/** Transient errors are retried in-process with full jitter; the Workflow step adds a second, slower layer. */
export const PAGE_RETRY: BackoffOptions & { maxAttempts: number } = { baseMs: 1000, capMs: 20_000, maxAttempts: 4 };

export interface SyncDeps {
  db: D1Database;
  connector: Connector;
  userId: string;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
}

export interface PageResult {
  done: boolean;
  received: number;
  changed: number;
  skipped: number;
}

export interface RunTotals {
  pages: number;
  received: number;
  changed: number;
  skipped: number;
}

export function startRun(deps: SyncDeps): Promise<boolean> {
  return acquireLease(deps.db, deps.userId, deps.connector.source, deps.now(), LEASE_TTL_MS);
}

/**
 * Fetches one page, commits its events atomically, and only then advances the cursor.
 * If the process dies between the two writes the next run re-fetches the page; the upsert makes that harmless.
 */
export async function syncOnePage(deps: SyncDeps): Promise<PageResult> {
  const { db, connector, userId } = deps;
  const state = await getSyncState(db, userId, connector.source);
  const cursor = state?.cursor ?? null;

  const page = await withRetry(() => connector.incrementalSync({ userId }, cursor), {
    ...PAGE_RETRY,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.rand ? { rand: deps.rand } : {}),
  });

  const events: CanonicalEvent[] = [];
  let skipped = 0;
  for (const raw of page.items) {
    const normalized = connector.normalize(raw);
    if (normalized.length === 0) skipped++;
    for (const e of normalized) {
      // One malformed item must not block the rest of the page.
      if (validateEvent(e).length === 0) events.push(e);
      else skipped++;
    }
  }

  const { received, changed } = await upsertEvents(db, userId, events, deps.now());
  const next = page.checkpoint !== undefined ? page.checkpoint : page.nextCursor;
  if (next !== null && next !== cursor) await saveCursor(db, userId, connector.source, next);
  return { done: page.nextCursor === null, received, changed, skipped };
}

export function failureCode(e: unknown): { code: string; retryable: boolean } {
  if (e instanceof ConnectorError) return { code: e.code ?? "provider_error", retryable: e.retryable };
  return { code: "unknown", retryable: true };
}

export async function finishRun(deps: SyncDeps, outcome: { ok: true } | { ok: false; code: string }): Promise<void> {
  const { db, userId, connector } = deps;
  if (outcome.ok) await recordSuccess(db, userId, connector.source, deps.now());
  else await recordFailure(db, userId, connector.source, outcome.code, deps.now());
}

/** Runs a whole sync without Workflows; the Workflow performs the same three phases as separate durable steps. */
export async function runSync(deps: SyncDeps, maxPages = MAX_PAGES_PER_RUN): Promise<
  { ok: true; skippedLease?: false; totals: RunTotals } | { ok: true; skippedLease: true } | { ok: false; code: string; totals: RunTotals }
> {
  if (!(await startRun(deps))) return { ok: true, skippedLease: true };
  const totals: RunTotals = { pages: 0, received: 0, changed: 0, skipped: 0 };
  try {
    for (let i = 0; i < maxPages; i++) {
      const r = await syncOnePage(deps);
      totals.pages++;
      totals.received += r.received;
      totals.changed += r.changed;
      totals.skipped += r.skipped;
      if (r.done) break;
    }
    await finishRun(deps, { ok: true });
    return { ok: true, totals };
  } catch (e) {
    const { code } = failureCode(e);
    await finishRun(deps, { ok: false, code });
    return { ok: false, code, totals };
  }
}
