import { decodeCursor, encodeCursor } from "../core/cursor.js";
import { SOURCES, type SourceId } from "../core/event.js";
import { listEvents, type ListFilters, type Position } from "../db/events.js";
import { apiError, json } from "./http.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const ALLOWED = new Set(["from", "to", "source", "type", "limit", "cursor"]);
const TYPE = /^[a-z][a-z0-9_]{0,63}$/;
const MS = /^\d{1,15}$/;

function fingerprint(f: ListFilters): string {
  return JSON.stringify([f.from ?? null, f.to ?? null, f.source ?? null, f.type ?? null]);
}

export async function handleListEvents(
  request: Request,
  db: D1Database,
  userId: string,
  cursorSecret: string,
  now: number,
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) if (!ALLOWED.has(key)) return apiError(400, "unknown_parameter", { parameter: key });

  const filters: ListFilters = {};
  for (const name of ["from", "to"] as const) {
    const raw = params.get(name);
    if (raw === null) continue;
    if (!MS.test(raw)) return apiError(400, "invalid_parameter", { parameter: name });
    filters[name] = Number(raw);
  }
  const source = params.get("source");
  if (source !== null) {
    if (!SOURCES.includes(source as SourceId)) return apiError(400, "invalid_parameter", { parameter: "source" });
    filters.source = source as SourceId;
  }
  const type = params.get("type");
  if (type !== null) {
    if (!TYPE.test(type)) return apiError(400, "invalid_parameter", { parameter: "type" });
    filters.type = type;
  }

  let limit = DEFAULT_LIMIT;
  const rawLimit = params.get("limit");
  if (rawLimit !== null) {
    limit = Number(rawLimit);
    if (!/^\d{1,4}$/.test(rawLimit) || limit < 1 || limit > MAX_LIMIT) {
      return apiError(400, "invalid_parameter", { parameter: "limit", max: MAX_LIMIT });
    }
  }

  let after: Position | undefined;
  let asOf = now;
  const rawCursor = params.get("cursor");
  if (rawCursor !== null) {
    const c = await decodeCursor(rawCursor, cursorSecret);
    if (!c || c.f !== fingerprint(filters)) return apiError(400, "invalid_cursor");
    after = { startAt: c.s, source: c.src, externalId: c.ext };
    asOf = c.asOf;
  }

  const { items, hasMore } = await listEvents(db, userId, { filters, limit, asOf, ...(after ? { after } : {}) });
  const last = items.at(-1);
  const nextCursor =
    hasMore && last
      ? await encodeCursor(
          { v: 1, s: last.startAt, src: last.source, ext: last.externalId, asOf, f: fingerprint(filters) },
          cursorSecret,
        )
      : null;
  return json(200, { items, nextCursor, asOf });
}
