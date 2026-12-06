import { MAX_EVENTS_PER_BATCH, MAX_BODY_BYTES } from "../core/ingest.js";
import type { CanonicalEvent } from "../core/event.js";
import { parseAppleHealthSample } from "../connectors/apple-health.js";
import { getBatch, recordBatch, sha256Hex } from "../db/batches.js";
import { upsertEvents } from "../db/events.js";
import { apiError, json, readLimitedText } from "./http.js";

const BATCH_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SAMPLE_KEYS = new Set(["name", "source", "duration", "endDate", "startDate", "end_date", "start_date", "unit", "value", "type"]);

export interface AppleHealthIngestDeps {
  db: D1Database;
  userId: string;
  now: number;
}

interface RawBody {
  batchId?: string;
  samples: Record<string, unknown>[];
  events: CanonicalEvent[];
}

type ParseFailure = { ok: false; code: string; index?: number; reason?: string };

function parseRawBody(raw: unknown): { ok: true; body: RawBody } | ParseFailure {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, code: "validation_failed" };
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "batchId" && key !== "samples")) return { ok: false, code: "validation_failed" };
  if (body["batchId"] !== undefined && (typeof body["batchId"] !== "string" || !BATCH_ID.test(body["batchId"]))) {
    return { ok: false, code: "invalid_batch_id" };
  }
  const samples = body["samples"];
  if (!Array.isArray(samples) || samples.length < 1 || samples.length > MAX_EVENTS_PER_BATCH) return { ok: false, code: "invalid_samples" };
  const events: CanonicalEvent[] = [];
  for (const [index, sample] of samples.entries()) {
    if (typeof sample === "object" && sample !== null && !Array.isArray(sample) && Object.keys(sample).some((key) => !SAMPLE_KEYS.has(key))) {
      return { ok: false, code: "invalid_sample", index, reason: "unknown_field" };
    }
    const parsed = parseAppleHealthSample(sample);
    if (!parsed.ok) return { ok: false, code: "invalid_sample", index, reason: parsed.reason };
    events.push(parsed.event);
  }
  return {
    ok: true,
    body: { ...(typeof body["batchId"] === "string" ? { batchId: body["batchId"] } : {}), samples: samples as Record<string, unknown>[], events },
  };
}

/** Processes small Shortcut batches inline so Apple Health works without R2 or Queue resources. */
export async function handleAppleHealthIngest(request: Request, deps: AppleHealthIngestDeps): Promise<Response> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return apiError(415, "content_type_must_be_json");
  }
  const text = await readLimitedText(request, MAX_BODY_BYTES);
  if (text === null) return apiError(413, "body_too_large", { maxBytes: MAX_BODY_BYTES });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return apiError(400, "invalid_json");
  }
  const parsed = parseRawBody(parsedJson);
  if (!parsed.ok) {
    return apiError(422, parsed.code, parsed.index === undefined ? {} : { index: parsed.index, reason: parsed.reason });
  }

  const batchId = parsed.body.batchId ?? crypto.randomUUID().replaceAll("-", "");
  const payload = JSON.stringify({ source: "apple_health", samples: parsed.body.samples });
  const hash = await sha256Hex(payload);
  const existing = await getBatch(deps.db, deps.userId, batchId);
  if (existing) {
    if (existing.sha256 !== hash || existing.source !== "apple_health") return apiError(409, "batch_id_reused");
    if (existing.status !== "processed") return apiError(409, "batch_not_ready", { batchId });
    return json(200, { batchId, received: existing.receivedCount, changed: existing.changedCount, duplicate: true, status: "processed" });
  }

  const events = parsed.body.events;
  const { received, changed } = await upsertEvents(deps.db, deps.userId, events, deps.now);
  try {
    await recordBatch(
      deps.db,
      deps.userId,
      batchId,
      { source: "apple_health", sha256: hash, receivedCount: received, changedCount: changed },
      deps.now,
    );
  } catch {
    return apiError(503, "batch_store_unavailable", { batchId });
  }
  return json(200, { batchId, received, changed, duplicate: false, status: "processed" });
}
