import { normalizeAppleHealthSample } from "../connectors/apple-health.js";
import { getBatch, markBatchDead, markBatchProcessed } from "../db/batches.js";
import { upsertEvents } from "../db/events.js";
import type { IngestMessage } from "./types.js";

export interface QueueMessageLike<T> {
  body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface RawBucketLike {
  get(key: string): Promise<{ json<T>(): Promise<T> } | null>;
}

export interface QueueConsumerDeps {
  db: D1Database;
  archive: RawBucketLike;
  now: () => number;
}

const BATCH_ID = /^[A-Za-z0-9_-]{1,100}$/;

function validMessage(value: unknown): value is IngestMessage {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v["source"] === "apple_health" &&
    typeof v["userId"] === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v["userId"]) &&
    typeof v["batchId"] === "string" && BATCH_ID.test(v["batchId"]) &&
    typeof v["r2Key"] === "string" && v["r2Key"].startsWith(`${v["userId"]}/apple_health/`) && v["r2Key"].length <= 256
  );
}

export async function processIngestMessage(message: QueueMessageLike<IngestMessage>, deps: QueueConsumerDeps): Promise<void> {
  try {
    if (!validMessage(message.body)) throw new Error("invalid_message");
    const { userId, source, batchId, r2Key } = message.body;
    const batch = await getBatch(deps.db, userId, batchId);
    if (!batch || batch.source !== source || batch.r2Key !== r2Key) throw new Error("batch_not_found");
    if (batch.status === "processed" || batch.status === "dead") {
      message.ack();
      return;
    }

    const object = await deps.archive.get(r2Key);
    if (!object) throw new Error("archive_missing");
    const raw = await object.json<{ source: string; samples: unknown[] }>();
    if (raw.source !== source || !Array.isArray(raw.samples)) throw new Error("archive_invalid");

    const events = raw.samples.flatMap((sample) => normalizeAppleHealthSample(sample));
    const { changed } = await upsertEvents(deps.db, userId, events, deps.now());
    await markBatchProcessed(deps.db, userId, batchId, changed, deps.now());
    message.ack();
  } catch {
    message.retry({ delaySeconds: 30 });
  }
}

export async function processDeadLetter(message: QueueMessageLike<IngestMessage>, db: D1Database): Promise<void> {
  try {
    if (validMessage(message.body)) await markBatchDead(db, message.body.userId, message.body.batchId);
    message.ack();
  } catch {
    message.retry({ delaySeconds: 30 });
  }
}
