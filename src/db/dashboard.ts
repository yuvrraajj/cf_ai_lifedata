import { DAY_MS, IST_OFFSET_MS, type DayRange } from "../core/days.js";
import { ASLEEP_STAGES, SLEEP_STAGES, type HealthMetric, type SleepStage } from "../core/health-metrics.js";

const dayOf = (column: string) => `strftime('%Y-%m-%d', (${column} + ${IST_OFFSET_MS}) / 1000, 'unixepoch')`;
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

export interface DailyPoint {
  date: string;
  /** Total, average, latest reading, asleep minutes or workout minutes, depending on the metric. */
  value: number | null;
  count: number;
  min: number | null;
  max: number | null;
  stages: Partial<Record<SleepStage, number>> | null;
}

type Row = { day: string; total: number | null; n: number; lo?: number | null; hi?: number | null };

function fill(range: DayRange, rows: Map<string, Omit<DailyPoint, "date">>): DailyPoint[] {
  return range.days.map((date) => ({ date, ...(rows.get(date) ?? { value: null, count: 0, min: null, max: null, stages: null }) }));
}

/** One point per IST day in the range; days without samples have a null value. */
export async function healthDaily(db: D1Database, userId: string, metric: HealthMetric, range: DayRange): Promise<DailyPoint[]> {
  const base = "FROM events WHERE user_id = ? AND source = 'apple_health' AND type = ? AND start_at >= ? AND start_at < ?";
  const args = [userId, metric.id, range.fromMs, range.toMs];
  const out = new Map<string, Omit<DailyPoint, "date">>();

  if (metric.aggregation === "sleep") {
    // Sleep belongs to the IST day it ends, so include sessions that started the evening before.
    const { results } = await db
      .prepare(
        `SELECT ${dayOf("end_at")} AS day, json_extract(payload, '$.category') AS stage, COUNT(*) AS n,
                SUM(end_at - start_at) / 60000.0 AS minutes
         FROM events WHERE user_id = ? AND source = 'apple_health' AND type = ?
           AND start_at >= ? AND start_at < ? AND end_at >= ? AND end_at < ?
         GROUP BY day, stage`,
      )
      .bind(userId, metric.id, range.fromMs - DAY_MS, range.toMs, range.fromMs, range.toMs)
      .all<{ day: string; stage: string; n: number; minutes: number }>();
    for (const r of results) {
      if (!(SLEEP_STAGES as readonly string[]).includes(r.stage)) continue;
      const point = out.get(r.day) ?? { value: null, count: 0, min: null, max: null, stages: {} };
      point.stages![r.stage as SleepStage] = round(r.minutes, 1);
      point.count += r.n;
      if (ASLEEP_STAGES.includes(r.stage as SleepStage)) point.value = round((point.value ?? 0) + r.minutes, 1);
      out.set(r.day, point);
    }
    return fill(range, out);
  }

  if (metric.aggregation === "latest") {
    const { results } = await db
      .prepare(
        `SELECT day, total, n FROM (
           SELECT ${dayOf("start_at")} AS day, value AS total,
                  ROW_NUMBER() OVER (PARTITION BY ${dayOf("start_at")} ORDER BY start_at DESC, external_id DESC) AS rn,
                  COUNT(*) OVER (PARTITION BY ${dayOf("start_at")}) AS n
           ${base}) WHERE rn = 1`,
      )
      .bind(...args)
      .all<Row>();
    for (const r of results) out.set(r.day, { value: r.total === null ? null : round(r.total), count: r.n, min: null, max: null, stages: null });
    return fill(range, out);
  }

  const select = metric.aggregation === "stats" ? "AVG(value) AS total, MIN(value) AS lo, MAX(value) AS hi" : "SUM(value) AS total";
  const { results } = await db.prepare(`SELECT ${dayOf("start_at")} AS day, ${select}, COUNT(*) AS n ${base} GROUP BY day`).bind(...args).all<Row>();
  for (const r of results) {
    out.set(r.day, {
      value: r.total === null ? null : round(r.total, metric.aggregation === "stats" ? 1 : 2),
      count: r.n,
      min: r.lo ?? null,
      max: r.hi ?? null,
      stages: null,
    });
  }
  return fill(range, out);
}

export interface MusicDay {
  date: string;
  plays: number;
  /** Sum of track lengths, not measured listening time. */
  estimatedHours: number;
}

export async function musicDaily(db: D1Database, userId: string, range: DayRange): Promise<MusicDay[]> {
  const { results } = await db
    .prepare(
      `SELECT ${dayOf("start_at")} AS day, COUNT(*) AS n, COALESCE(SUM(value), 0) AS seconds
       FROM events WHERE user_id = ? AND type = 'track_play' AND source = 'spotify' AND start_at >= ? AND start_at < ?
       GROUP BY day`,
    )
    .bind(userId, range.fromMs, range.toMs)
    .all<{ day: string; n: number; seconds: number }>();
  const byDay = new Map(results.map((r) => [r.day, r]));
  return range.days.map((date) => {
    const r = byDay.get(date);
    return { date, plays: r?.n ?? 0, estimatedHours: r ? round(r.seconds / 3600) : 0 };
  });
}

export interface TrackRow {
  trackId: string;
  trackName: string | null;
  artist: string | null;
  plays: number;
}

export async function topTracks(db: D1Database, userId: string, range: DayRange, limit: number): Promise<TrackRow[]> {
  const { results } = await db
    .prepare(
      `SELECT json_extract(payload, '$.trackId') AS track_id, MAX(json_extract(payload, '$.trackName')) AS track_name,
              MAX(json_extract(payload, '$.artistNames[0]')) AS artist, COUNT(*) AS plays
       FROM events WHERE user_id = ? AND type = 'track_play' AND source = 'spotify' AND start_at >= ? AND start_at < ?
         AND json_extract(payload, '$.trackId') IS NOT NULL
       GROUP BY track_id ORDER BY plays DESC, track_name ASC LIMIT ?`,
    )
    .bind(userId, range.fromMs, range.toMs, limit)
    .all<{ track_id: string; track_name: string | null; artist: string | null; plays: number }>();
  return results.map((r) => ({ trackId: r.track_id, trackName: r.track_name, artist: r.artist, plays: r.plays }));
}

export async function lastHealthSampleAt(db: D1Database, userId: string, type: string): Promise<number | null> {
  const row = await db
    .prepare("SELECT start_at FROM events WHERE user_id = ? AND type = ? AND source = 'apple_health' ORDER BY start_at DESC LIMIT 1")
    .bind(userId, type)
    .first<{ start_at: number }>();
  return row?.start_at ?? null;
}

export async function lastUploadAt(db: D1Database, userId: string, source: string): Promise<number | null> {
  const row = await db
    .prepare("SELECT MAX(received_at) AS at FROM ingest_batches WHERE user_id = ? AND source = ?")
    .bind(userId, source)
    .first<{ at: number | null }>();
  return row?.at ?? null;
}
