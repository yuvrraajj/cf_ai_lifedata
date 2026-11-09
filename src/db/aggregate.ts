import type { SourceId } from "../core/event.js";

export interface RangeFilter {
  /** Inclusive epoch ms. */
  from: number;
  /** Exclusive epoch ms. */
  to: number;
  source?: SourceId;
  type?: string;
}

export interface GroupSummary {
  source: string;
  type: string;
  count: number;
  /** Sum of `value`; null when no event in the group has a value. */
  totalValue: number | null;
  unit: string | null;
  /** Distinct track ids for track_play groups; null for other types. */
  distinctTracks: number | null;
  firstAt: number;
  lastAt: number;
}

function where(userId: string, f: RangeFilter, extra: string[] = []): { sql: string; args: (string | number)[] } {
  const clauses = ["e.user_id = ?", "e.start_at >= ?", "e.start_at < ?", ...extra];
  const args: (string | number)[] = [userId, f.from, f.to];
  if (f.source) {
    clauses.push("e.source = ?");
    args.push(f.source);
  }
  if (f.type) {
    clauses.push("e.type = ?");
    args.push(f.type);
  }
  return { sql: clauses.join(" AND "), args };
}

/** Counts and sums per (source, type, unit), computed in SQL so the model never has to add anything up. */
export async function summarizeRange(db: D1Database, userId: string, f: RangeFilter): Promise<GroupSummary[]> {
  const w = where(userId, f);
  const { results } = await db
    .prepare(
      `SELECT e.source AS source, e.type AS type, e.unit AS unit, COUNT(*) AS n, SUM(e.value) AS total,
              COUNT(DISTINCT CASE WHEN e.type = 'track_play' THEN json_extract(e.payload, '$.trackId') END) AS tracks,
              MIN(e.start_at) AS first_at, MAX(e.start_at) AS last_at
       FROM events e WHERE ${w.sql}
       GROUP BY e.source, e.type, e.unit
       ORDER BY n DESC, e.source, e.type, e.unit`,
    )
    .bind(...w.args)
    .all<{ source: string; type: string; unit: string | null; n: number; total: number | null; tracks: number; first_at: number; last_at: number }>();
  return results.map((r) => ({
    source: r.source,
    type: r.type,
    count: r.n,
    totalValue: r.total,
    unit: r.unit,
    distinctTracks: r.type === "track_play" ? r.tracks : null,
    firstAt: r.first_at,
    lastAt: r.last_at,
  }));
}

export interface ArtistRow {
  artist: string;
  plays: number;
  seconds: number;
}

/** Most-played artists by play count (ties broken by name so results are stable). Names come from the stored payload. */
export async function topArtists(db: D1Database, userId: string, f: Omit<RangeFilter, "source" | "type">, limit: number): Promise<ArtistRow[]> {
  const w = where(userId, f, ["e.source = 'spotify'", "e.type = 'track_play'"]);
  const { results } = await db
    .prepare(
      `SELECT j.value AS artist, COUNT(*) AS plays, COALESCE(SUM(e.value), 0) AS seconds
       FROM events e, json_each(e.payload, '$.artistNames') j
       WHERE ${w.sql} AND typeof(j.value) = 'text'
       GROUP BY j.value
       ORDER BY plays DESC, artist ASC
       LIMIT ?`,
    )
    .bind(...w.args, limit)
    .all<{ artist: string; plays: number; seconds: number }>();
  return results.map((r) => ({ artist: r.artist, plays: r.plays, seconds: r.seconds }));
}

export interface LatestEvent {
  source: string;
  type: string;
  externalId: string;
  startAt: number;
  endAt: number | null;
  value: number | null;
  unit: string | null;
  payload: unknown;
}

/** Newest first, hard-capped by the caller. */
export async function latestEvents(db: D1Database, userId: string, f: RangeFilter, limit: number): Promise<LatestEvent[]> {
  const w = where(userId, f);
  const { results } = await db
    .prepare(
      `SELECT e.source, e.type, e.external_id, e.start_at, e.end_at, e.value, e.unit, e.payload
       FROM events e WHERE ${w.sql}
       ORDER BY e.start_at DESC, e.source, e.external_id LIMIT ?`,
    )
    .bind(...w.args, limit)
    .all<{ source: string; type: string; external_id: string; start_at: number; end_at: number | null; value: number | null; unit: string | null; payload: string }>();
  return results.map((r) => ({
    source: r.source,
    type: r.type,
    externalId: r.external_id,
    startAt: r.start_at,
    endAt: r.end_at,
    value: r.value,
    unit: r.unit,
    payload: JSON.parse(r.payload) as unknown,
  }));
}
