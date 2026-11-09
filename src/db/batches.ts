export interface BatchRecord {
  source: string;
  sha256: string;
  receivedCount: number;
  changedCount: number;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getBatch(db: D1Database, userId: string, batchId: string): Promise<BatchRecord | null> {
  const row = await db
    .prepare(
      "SELECT source, sha256, received_count, changed_count FROM ingest_batches WHERE user_id = ? AND batch_id = ?",
    )
    .bind(userId, batchId)
    .first<{ source: string; sha256: string; received_count: number; changed_count: number }>();
  return row
    ? { source: row.source, sha256: row.sha256, receivedCount: row.received_count, changedCount: row.changed_count }
    : null;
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
