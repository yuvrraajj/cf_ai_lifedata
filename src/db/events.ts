import type { CanonicalEvent, SourceId } from "../core/event.js";

export interface EventRow {
  source: SourceId;
  type: string;
  externalId: string;
  startAt: number;
  endAt: number | null;
  value: number | null;
  unit: string | null;
  payload: unknown;
  schemaVer: number;
  ingestedAt: number;
}

export interface ListFilters {
  from?: number;
  to?: number;
  source?: SourceId;
  type?: string;
}

export interface Position {
  startAt: number;
  source: string;
  externalId: string;
}

// Idempotency lives here (ADR 0004): the primary key plus a conditional update make replays no-ops.
// `IS NOT` compares NULLs correctly, so unchanged rows are not rewritten.
const UPSERT = `INSERT INTO events
  (user_id, source, external_id, type, start_at, end_at, value, unit, payload, schema_ver, ingested_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (user_id, source, external_id) DO UPDATE SET
    type = excluded.type, start_at = excluded.start_at, end_at = excluded.end_at,
    value = excluded.value, unit = excluded.unit, payload = excluded.payload,
    schema_ver = excluded.schema_ver, updated_at = excluded.updated_at
  WHERE events.type IS NOT excluded.type OR events.start_at IS NOT excluded.start_at
    OR events.end_at IS NOT excluded.end_at OR events.value IS NOT excluded.value
    OR events.unit IS NOT excluded.unit OR events.payload IS NOT excluded.payload
    OR events.schema_ver IS NOT excluded.schema_ver`;

/** One D1 batch, which D1 runs as a single transaction: either every event is written or none. */
export async function upsertEvents(
  db: D1Database,
  userId: string,
  events: CanonicalEvent[],
  now: number,
): Promise<{ received: number; changed: number }> {
  if (events.length === 0) return { received: 0, changed: 0 };
  const stmt = db.prepare(UPSERT);
  const results = await db.batch(
    events.map((e) =>
      stmt.bind(
        userId, e.source, e.externalId, e.type, e.startAt, e.endAt, e.value, e.unit,
        JSON.stringify(e.payload), e.schemaVer, now, now,
      ),
    ),
  );
  const changed = results.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
  return { received: events.length, changed };
}

interface DbRow {
  source: SourceId;
  type: string;
  external_id: string;
  start_at: number;
  end_at: number | null;
  value: number | null;
  unit: string | null;
  payload: string;
  schema_ver: number;
  ingested_at: number;
}

export interface ListQuery {
  filters: ListFilters;
  limit: number;
  after?: Position;
  asOf: number;
}

/** Keyset pagination (ADR 0003): seek past the last position on the (start_at, source, external_id) index. */
export async function listEvents(
  db: D1Database,
  userId: string,
  q: ListQuery,
): Promise<{ items: EventRow[]; hasMore: boolean }> {
  const where = ["user_id = ?", "ingested_at <= ?"];
  const args: (string | number)[] = [userId, q.asOf];
  const { from, to, source, type } = q.filters;
  if (from !== undefined) {
    where.push("start_at >= ?");
    args.push(from);
  }
  if (to !== undefined) {
    where.push("start_at < ?");
    args.push(to);
  }
  if (source !== undefined) {
    where.push("source = ?");
    args.push(source);
  }
  if (type !== undefined) {
    where.push("type = ?");
    args.push(type);
  }
  if (q.after) {
    where.push("(start_at, source, external_id) > (?, ?, ?)");
    args.push(q.after.startAt, q.after.source, q.after.externalId);
  }
  args.push(q.limit + 1);

  const { results } = await db
    .prepare(
      `SELECT source, type, external_id, start_at, end_at, value, unit, payload, schema_ver, ingested_at
       FROM events WHERE ${where.join(" AND ")}
       ORDER BY start_at, source, external_id LIMIT ?`,
    )
    .bind(...args)
    .all<DbRow>();

  const items = results.slice(0, q.limit).map(
    (r): EventRow => ({
      source: r.source,
      type: r.type,
      externalId: r.external_id,
      startAt: r.start_at,
      endAt: r.end_at,
      value: r.value,
      unit: r.unit,
      payload: JSON.parse(r.payload) as unknown,
      schemaVer: r.schema_ver,
      ingestedAt: r.ingested_at,
    }),
  );
  return { items, hasMore: results.length > q.limit };
}

export async function countEvents(db: D1Database, userId: string): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM events WHERE user_id = ?").bind(userId).first<{ n: number }>();
  return row?.n ?? 0;
}
