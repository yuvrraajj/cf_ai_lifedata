import { MAX_EVENTS_PER_BATCH, MAX_BODY_BYTES } from "../core/ingest.js";
import { normalizeAppleHealthSample } from "../connectors/apple-health.js";
import { getBatch, recordReceivedBatch, sha256Hex } from "../db/batches.js";
import type { IngestMessage } from "../queues/types.js";
import { apiError, json, readLimitedText } from "./http.js";

const BATCH_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SAMPLE_KEYS = new Set(["name", "source", "duration", "endDate", "startDate", "end_date", "start_date", "unit", "value", "type"]);

export interface RawArchive {
  put(key: string, value: string, options?: R2PutOptions): Promise<unknown>;
}

export interface IngestQueue {
  send(body: IngestMessage, options?: QueueSendOptions): Promise<unknown>;
}

export interface AppleHealthIngestDeps {
  db: D1Database;
  archive?: RawArchive;
  queue?: IngestQueue;
  userId: string;
  now: number;
}

interface RawBody {
  batchId?: string;
  samples: Record<string, unknown>[];
}

function parseRawBody(raw: unknown): { ok: true; body: RawBody } | { ok: false; code: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, code: "validation_failed" };
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "batchId" && key !== "samples")) return { ok: false, code: "validation_failed" };
  if (body["batchId"] !== undefined && (typeof body["batchId"] !== "string" || !BATCH_ID.test(body["batchId"]))) {
    return { ok: false, code: "invalid_batch_id" };
  }
  const samples = body["samples"];
  if (!Array.isArray(samples) || samples.length < 1 || samples.length > MAX_EVENTS_PER_BATCH) return { ok: false, code: "invalid_samples" };
  for (const sample of samples) {
    if (typeof sample !== "object" || sample === null || Array.isArray(sample)) return { ok: false, code: "invalid_sample" };
    if (Object.keys(sample).some((key) => !SAMPLE_KEYS.has(key))) return { ok: false, code: "invalid_sample" };
    if (normalizeAppleHealthSample(sample).length !== 1) return { ok: false, code: "invalid_sample" };
  }
  return { ok: true, body: { ...(typeof body["batchId"] === "string" ? { batchId: body["batchId"] } : {}), samples: samples as Record<string, unknown>[] } };
}

function responseForExisting(batch: NonNullable<Awaited<ReturnType<typeof getBatch>>>, batchId: string): Response | null {
  if (batch.status === "processed") {
    return json(200, { batchId, received: batch.receivedCount, changed: batch.changedCount, duplicate: true, status: "processed" });
  }
  if (batch.status === "dead") return apiError(409, "batch_dead", { batchId });
  return null;
}

/** Archives raw samples privately before queueing a minimal R2 reference. */
export async function handleAppleHealthIngest(request: Request, deps: AppleHealthIngestDeps): Promise<Response> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return apiError(415, "content_type_must_be_json");
  }
  if (!deps.archive || !deps.queue) return apiError(503, "ingest_not_configured");
  const text = await readLimitedText(request, MAX_BODY_BYTES);
  if (text === null) return apiError(413, "body_too_large", { maxBytes: MAX_BODY_BYTES });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return apiError(400, "invalid_json");
  }
  const parsed = parseRawBody(parsedJson);
  if (!parsed.ok) return apiError(422, parsed.code);

  const batchId = parsed.body.batchId ?? crypto.randomUUID().replaceAll("-", "");
  const payload = JSON.stringify({ source: "apple_health", samples: parsed.body.samples });
  const hash = await sha256Hex(payload);
  const existing = await getBatch(deps.db, deps.userId, batchId);
  if (existing) {
    if (existing.sha256 !== hash || existing.source !== "apple_health") return apiError(409, "batch_id_reused");
    const response = responseForExisting(existing, batchId);
    if (response) return response;
    if (!existing.r2Key) return apiError(503, "batch_archive_missing", { batchId });
    try {
      await deps.queue.send({ userId: deps.userId, source: "apple_health", batchId, r2Key: existing.r2Key });
    } catch {
      return apiError(503, "queue_unavailable", { batchId });
    }
    return json(202, { batchId, received: existing.receivedCount, changed: 0, duplicate: true, status: "received" });
  }

  const date = new Date(deps.now).toISOString().slice(0, 10).replaceAll("-", "/");
  const r2Key = `${deps.userId}/apple_health/${date}/${batchId}-${hash}.json`;
  try {
    await deps.archive.put(r2Key, payload, { httpMetadata: { contentType: "application/json" } });
  } catch {
    return apiError(503, "archive_unavailable");
  }
  let inserted: boolean;
  try {
    inserted = await recordReceivedBatch(
      deps.db,
      deps.userId,
      batchId,
      { source: "apple_health", sha256: hash, receivedCount: parsed.body.samples.length, r2Key },
      deps.now,
    );
  } catch {
    return apiError(503, "batch_store_unavailable", { batchId });
  }
  if (!inserted) {
    const raced = await getBatch(deps.db, deps.userId, batchId);
    if (!raced || raced.sha256 !== hash || raced.source !== "apple_health") return apiError(409, "batch_id_reused");
    const response = responseForExisting(raced, batchId);
    if (response) return response;
  }

  try {
    await deps.queue.send({ userId: deps.userId, source: "apple_health", batchId, r2Key });
  } catch {
    return apiError(503, "queue_unavailable", { batchId });
  }
  return json(202, { batchId, received: parsed.body.samples.length, changed: 0, duplicate: !inserted, status: "received" });
}
