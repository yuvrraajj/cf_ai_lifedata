export interface BatchRecord {
  source: string;
  sha256: string;
  receivedCount: number;
  changedCount: number;
}

export interface BatchState extends BatchRecord {
  status: string;
  r2Key: string | null;
}

export interface PendingBatch {
  userId: string;
  source: "apple_health";
  batchId: string;
  r2Key: string;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getBatch(db: D1Database, userId: string, batchId: string): Promise<BatchState | null> {
  const row = await db
    .prepare(
      "SELECT source, sha256, received_count, changed_count, status, r2_key FROM ingest_batches WHERE user_id = ? AND batch_id = ?",
    )
    .bind(userId, batchId)
    .first<{ source: string; sha256: string; received_count: number; changed_count: number; status: string; r2_key: string | null }>();
  return row
    ? {
        source: row.source,
        sha256: row.sha256,
        receivedCount: row.received_count,
        changedCount: row.changed_count,
        status: row.status,
        r2Key: row.r2_key,
      }
    : null;
}

export async function recordReceivedBatch(
  db: D1Database,
  userId: string,
  batchId: string,
  rec: Omit<BatchRecord, "changedCount"> & { r2Key: string },
  now: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO ingest_batches
         (user_id, batch_id, source, status, received_count, changed_count, r2_key, sha256, received_at)
       VALUES (?, ?, ?, 'received', ?, 0, ?, ?, ?)
       ON CONFLICT (user_id, batch_id) DO NOTHING`,
    )
    .bind(userId, batchId, rec.source, rec.receivedCount, rec.r2Key, rec.sha256, now)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function markBatchProcessed(db: D1Database, userId: string, batchId: string, changedCount: number, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE ingest_batches SET status = 'processed', changed_count = ?, processed_at = ?, error_code = NULL
       WHERE user_id = ? AND batch_id = ? AND status != 'processed'`,
    )
    .bind(changedCount, now, userId, batchId)
    .run();
}

export async function markBatchDead(db: D1Database, userId: string, batchId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE ingest_batches SET status = 'dead', error_code = 'max_retries_exceeded'
       WHERE user_id = ? AND batch_id = ? AND status = 'received'`,
    )
    .bind(userId, batchId)
    .run();
}

export async function listPendingBatches(db: D1Database, receivedBefore: number, limit: number): Promise<PendingBatch[]> {
  const { results } = await db
    .prepare(
      `SELECT user_id, source, batch_id, r2_key FROM ingest_batches
       WHERE source = 'apple_health' AND status = 'received' AND received_at <= ? AND r2_key IS NOT NULL
       ORDER BY received_at, user_id, batch_id LIMIT ?`,
    )
    .bind(receivedBefore, limit)
    .all<{ user_id: string; source: "apple_health"; batch_id: string; r2_key: string }>();
  return results.map((r) => ({ userId: r.user_id, source: r.source, batchId: r.batch_id, r2Key: r.r2_key }));
}

/** Written after the events commit; if the process dies in between, a replay re-upserts harmlessly. */
export async function recordBatch(
  db: D1Database,
  userId: string,
  batchId: string,
  rec: BatchRecord,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ingest_batches
         (user_id, batch_id, source, status, received_count, changed_count, sha256, received_at, processed_at)
       VALUES (?, ?, ?, 'processed', ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, batch_id) DO NOTHING`,
    )
    .bind(userId, batchId, rec.source, rec.receivedCount, rec.changedCount, rec.sha256, now, now)
    .run();
}
