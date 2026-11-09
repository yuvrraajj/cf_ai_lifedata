export type SyncStatus = "idle" | "running" | "failing" | "reauth_required";

export interface SyncStateRow {
  source: string;
  cursor: string | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  consecutiveFailures: number;
  status: SyncStatus;
  leaseUntil: number | null;
}

/** After this many consecutive failed runs the source is flagged `failing`. */
export const FAILING_AFTER = 3;
/** Codes that mean the user must authorize again; retrying cannot help. */
export const REAUTH_CODES = new Set(["invalid_grant", "invalid_client", "unauthorized", "forbidden", "decrypt_failed", "not_connected"]);

interface DbRow {
  source: string;
  cursor: string | null;
  last_success_at: number | null;
  last_error: string | null;
  last_error_at: number | null;
  consecutive_failures: number;
  status: SyncStatus;
  lease_until: number | null;
}

const toRow = (r: DbRow): SyncStateRow => ({
  source: r.source,
  cursor: r.cursor,
  lastSuccessAt: r.last_success_at,
  lastError: r.last_error,
  lastErrorAt: r.last_error_at,
  consecutiveFailures: r.consecutive_failures,
  status: r.status,
  leaseUntil: r.lease_until,
});

const COLUMNS = "source, cursor, last_success_at, last_error, last_error_at, consecutive_failures, status, lease_until";

export async function getSyncState(db: D1Database, userId: string, source: string): Promise<SyncStateRow | null> {
  const r = await db.prepare(`SELECT ${COLUMNS} FROM sync_state WHERE user_id = ? AND source = ?`).bind(userId, source).first<DbRow>();
  return r ? toRow(r) : null;
}

export async function listSyncStates(db: D1Database, userId: string): Promise<SyncStateRow[]> {
  const { results } = await db.prepare(`SELECT ${COLUMNS} FROM sync_state WHERE user_id = ? ORDER BY source`).bind(userId).all<DbRow>();
  return results.map(toRow);
}

/** One atomic statement: succeeds only if no unexpired lease exists, so two runs cannot overlap. */
export async function acquireLease(db: D1Database, userId: string, source: string, now: number, ttlMs: number): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT INTO sync_state (user_id, source, status, lease_until) VALUES (?, ?, 'running', ?)
       ON CONFLICT (user_id, source) DO UPDATE SET status = 'running', lease_until = excluded.lease_until
       WHERE sync_state.lease_until IS NULL OR sync_state.lease_until < ?`,
    )
    .bind(userId, source, now + ttlMs, now)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

/** Called only after the events the cursor covers were committed. */
export async function saveCursor(db: D1Database, userId: string, source: string, cursor: string): Promise<void> {
  await db.prepare("UPDATE sync_state SET cursor = ? WHERE user_id = ? AND source = ?").bind(cursor, userId, source).run();
}

export async function recordSuccess(db: D1Database, userId: string, source: string, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE sync_state SET status = 'idle', lease_until = NULL, consecutive_failures = 0,
         last_success_at = ?, last_error = NULL, last_error_at = NULL
       WHERE user_id = ? AND source = ?`,
    )
    .bind(now, userId, source)
    .run();
}

/** `code` is a short machine-readable reason; provider messages and bodies are never stored. */
export async function recordFailure(db: D1Database, userId: string, source: string, code: string, now: number): Promise<void> {
  const safe = /^[a-z_]{1,40}$/.test(code) ? code : "unknown";
  await db
    .prepare(
      `UPDATE sync_state SET lease_until = NULL, last_error = ?, last_error_at = ?,
         consecutive_failures = consecutive_failures + 1,
         status = CASE WHEN ? THEN 'reauth_required'
                       WHEN consecutive_failures + 1 >= ? THEN 'failing' ELSE 'idle' END
       WHERE user_id = ? AND source = ?`,
    )
    .bind(safe, now, REAUTH_CODES.has(safe) ? 1 : 0, FAILING_AFTER, userId, source)
    .run();
}

/** A fresh authorization clears a `reauth_required` flag so the next scheduled run can proceed. */
export async function markReconnected(db: D1Database, userId: string, source: string): Promise<void> {
  await db
    .prepare(
      `UPDATE sync_state SET status = 'idle', consecutive_failures = 0, last_error = NULL, last_error_at = NULL
       WHERE user_id = ? AND source = ? AND status = 'reauth_required'`,
    )
    .bind(userId, source)
    .run();
}

export async function deleteSyncState(db: D1Database, userId: string, source: string): Promise<void> {
  await db.prepare("DELETE FROM sync_state WHERE user_id = ? AND source = ?").bind(userId, source).run();
}
