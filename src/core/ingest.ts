import { SCHEMA_VERSION, validateEvent, type CanonicalEvent, type SourceId } from "./event.js";

export const MAX_EVENTS_PER_BATCH = 500;
export const MAX_BODY_BYTES = 1_048_576;
const MAX_ERRORS = 20;
const BATCH_ID = /^[A-Za-z0-9_-]{1,100}$/;
const TYPE = /^[a-z][a-z0-9_]{0,63}$/;
const EVENT_KEYS = new Set(["source", "type", "externalId", "startAt", "endAt", "value", "unit", "payload", "schemaVer"]);

export type ParseResult =
  | { ok: true; batchId: string | null; events: CanonicalEvent[] }
  | { ok: false; errors: string[] };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseEvent(raw: unknown, source: SourceId, i: number, errors: string[]): CanonicalEvent | null {
  const at = `events[${i}]`;
  if (!isObject(raw)) {
    errors.push(`${at}: must be an object`);
    return null;
  }
  const before = errors.length;
  for (const key of Object.keys(raw)) if (!EVENT_KEYS.has(key)) errors.push(`${at}: unknown field`);
  if (raw["source"] !== source) errors.push(`${at}.source: must equal the path source`);
  const { type, externalId, startAt, endAt, value, unit, payload, schemaVer } = raw;
  if (typeof type !== "string" || !TYPE.test(type)) errors.push(`${at}.type: invalid`);
  if (typeof externalId !== "string" || externalId.length < 1 || externalId.length > 256) {
    errors.push(`${at}.externalId: must be 1-256 characters`);
  }
  if (typeof startAt !== "number") errors.push(`${at}.startAt: must be a number`);
  if (endAt !== null && typeof endAt !== "number") errors.push(`${at}.endAt: must be a number or null`);
  if (value !== null && typeof value !== "number") errors.push(`${at}.value: must be a number or null`);
  if (unit !== null && (typeof unit !== "string" || unit.length < 1 || unit.length > 32)) {
    errors.push(`${at}.unit: must be 1-32 characters or null`);
  }
  if (!isObject(payload)) errors.push(`${at}.payload: must be an object`);
  if (!Number.isInteger(schemaVer) || (schemaVer as number) < 1 || (schemaVer as number) > SCHEMA_VERSION) {
    errors.push(`${at}.schemaVer: unsupported`);
  }
  if (errors.length > before) return null;

  // Built in a fixed key order so the batch hash does not depend on client key order.
  const event: CanonicalEvent = {
    source,
    type: type as string,
    externalId: externalId as string,
    startAt: startAt as number,
    endAt: endAt as number | null,
    value: value as number | null,
    unit: unit as string | null,
    payload: payload as Record<string, unknown>,
    schemaVer: schemaVer as number,
  };
  for (const message of validateEvent(event)) errors.push(`${at}.${message}`);
  return errors.length > before ? null : event;
}

/** Validates an ingest body without echoing any submitted values. */
export function parseIngestBody(body: unknown, source: SourceId): ParseResult {
  const errors: string[] = [];
  if (!isObject(body)) return { ok: false, errors: ["body: must be an object"] };
  for (const key of Object.keys(body)) if (key !== "batchId" && key !== "events") errors.push("body: unknown field");

  const rawBatchId = body["batchId"];
  let batchId: string | null = null;
  if (rawBatchId !== undefined) {
    if (typeof rawBatchId === "string" && BATCH_ID.test(rawBatchId)) batchId = rawBatchId;
    else errors.push("batchId: must match [A-Za-z0-9_-]{1,100}");
  }

  const rawEvents = body["events"];
  if (!Array.isArray(rawEvents) || rawEvents.length < 1 || rawEvents.length > MAX_EVENTS_PER_BATCH) {
    errors.push(`events: must be an array of 1-${MAX_EVENTS_PER_BATCH} items`);
    return { ok: false, errors };
  }

  const events: CanonicalEvent[] = [];
  for (let i = 0; i < rawEvents.length && errors.length < MAX_ERRORS; i++) {
    const event = parseEvent(rawEvents[i], source, i, errors);
    if (event) events.push(event);
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, MAX_ERRORS) };
  return { ok: true, batchId, events };
}
