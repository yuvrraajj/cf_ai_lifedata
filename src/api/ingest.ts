import { SOURCES, type SourceId } from "../core/event.js";
import { MAX_BODY_BYTES, parseIngestBody } from "../core/ingest.js";
import { getBatch, recordBatch, sha256Hex } from "../db/batches.js";
import { upsertEvents } from "../db/events.js";
import { apiError, json, readLimitedText } from "./http.js";

export async function handleIngest(
  request: Request,
  db: D1Database,
  userId: string,
  sourceParam: string,
  now: number,
): Promise<Response> {
  if (!SOURCES.includes(sourceParam as SourceId)) return apiError(404, "unknown_source");
  const source = sourceParam as SourceId;

  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return apiError(415, "content_type_must_be_json");
  }
  const text = await readLimitedText(request, MAX_BODY_BYTES);
  if (text === null) return apiError(413, "body_too_large", { maxBytes: MAX_BODY_BYTES });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return apiError(400, "invalid_json");
  }

  const parsed = parseIngestBody(body, source);
  if (!parsed.ok) return apiError(422, "validation_failed", { errors: parsed.errors });

  const hash = await sha256Hex(JSON.stringify(parsed.events));
  if (parsed.batchId !== null) {
    const existing = await getBatch(db, userId, parsed.batchId);
    if (existing) {
      if (existing.sha256 !== hash || existing.source !== source) return apiError(409, "batch_id_reused");
      return json(200, {
        batchId: parsed.batchId,
        received: existing.receivedCount,
        changed: existing.changedCount,
        duplicate: true,
      });
    }
  }

  const { received, changed } = await upsertEvents(db, userId, parsed.events, now);
  if (parsed.batchId !== null) {
    await recordBatch(db, userId, parsed.batchId, { source, sha256: hash, receivedCount: received, changedCount: changed }, now);
  }
  return json(200, { batchId: parsed.batchId, received, changed, duplicate: false });
}
