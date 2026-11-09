import { listPendingBatches } from "../db/batches.js";
import type { IngestQueue } from "../api/apple-health-ingest.js";

export const RECONCILE_AFTER_MS = 5 * 60_000;
export const RECONCILE_LIMIT = 50;

export async function reconcilePendingBatches(
  db: D1Database,
  queue: IngestQueue,
  now: number,
): Promise<{ examined: number; enqueued: number; failed: number }> {
  const pending = await listPendingBatches(db, now - RECONCILE_AFTER_MS, RECONCILE_LIMIT);
  let enqueued = 0;
  let failed = 0;
  for (const batch of pending) {
    try {
      await queue.send(batch);
      enqueued++;
    } catch {
      failed++;
    }
  }
  return { examined: pending.length, enqueued, failed };
}
