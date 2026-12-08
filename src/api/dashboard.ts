import { topArtists } from "../db/aggregate.js";
import { healthDaily, lastHealthSampleAt, lastUploadAt, musicDaily, topTracks } from "../db/dashboard.js";
import { listSyncStates } from "../db/sync-state.js";
import { listConnectedSources } from "../db/tokens.js";
import { istDate, lastDays, parseDayRange, TIMEZONE, type DayRange } from "../core/days.js";
import { HEALTH_METRICS, metricById, type HealthMetric } from "../core/health-metrics.js";
import { pearson } from "../core/insights.js";
import { apiError, json } from "./http.js";

export const OVERLAP_NOTE = "Health samples can overlap across devices or include corrections; totals may differ from the Health app.";
export const MUSIC_NOTE = "Listening hours are estimated from track lengths, not measured play time.";
const TOP_LIMIT = 10;

const describe = (m: HealthMetric) => ({ id: m.id, label: m.label, unit: m.unit, aggregation: m.aggregation });
const average = (values: (number | null)[]) => {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0 ? null : Math.round((present.reduce((a, b) => a + b, 0) / present.length) * 10) / 10;
};

function params(request: Request, allowed: string[]): URLSearchParams | Response {
  const search = new URL(request.url).searchParams;
  for (const key of search.keys()) if (!allowed.includes(key)) return apiError(400, "unknown_parameter", { parameter: key });
  return search;
}

function range(search: URLSearchParams): DayRange | Response {
  const parsed = parseDayRange(search.get("from"), search.get("to"));
  return parsed.ok ? parsed.range : apiError(400, parsed.error);
}

/** GET /v1/dashboard/overview: today and the last 7 IST days for every source, plus ingest status. */
export async function handleOverview(db: D1Database, userId: string, now: number): Promise<Response> {
  const week = lastDays(now, 7);
  const [health, music, connected, states, uploadedAt] = await Promise.all([
    Promise.all(
      HEALTH_METRICS.map(async (m) => {
        const [days, lastSampleAt] = await Promise.all([healthDaily(db, userId, m, week), lastHealthSampleAt(db, userId, m.id)]);
        return { ...describe(m), today: days.at(-1)?.value ?? null, average: average(days.map((d) => d.value)), days: days.map((d) => ({ date: d.date, value: d.value })), lastSampleAt };
      }),
    ),
    musicDaily(db, userId, week),
    listConnectedSources(db, userId),
    listSyncStates(db, userId),
    lastUploadAt(db, userId, "apple_health"),
  ]);
  const byId = new Map(states.map((s) => [s.source, s]));
  return json(200, {
    timezone: TIMEZONE,
    today: istDate(now),
    health,
    music: { today: music.at(-1) ?? null, days: music, note: MUSIC_NOTE },
    sources: connected.map((source) => {
      const s = byId.get(source);
      return { source, status: s?.status ?? "idle", lastSuccessAt: s?.lastSuccessAt ?? null, lastError: s?.lastError ?? null, consecutiveFailures: s?.consecutiveFailures ?? 0 };
    }),
    appleHealth: { lastUploadAt: uploadedAt },
    note: OVERLAP_NOTE,
  });
}

/** GET /v1/metrics: every registered Health metric and when it last received a sample. */
export async function handleMetricList(db: D1Database, userId: string): Promise<Response> {
  const metrics = await Promise.all(HEALTH_METRICS.map(async (m) => ({ ...describe(m), lastSampleAt: await lastHealthSampleAt(db, userId, m.id) })));
  return json(200, { metrics });
}

/** GET /v1/metrics/daily?metric=&from=&to= with inclusive IST dates. */
export async function handleDailyMetric(request: Request, db: D1Database, userId: string): Promise<Response> {
  const search = params(request, ["metric", "from", "to"]);
  if (search instanceof Response) return search;
  const metric = metricById(search.get("metric") ?? "");
  if (!metric) return apiError(400, "unknown_metric");
  const r = range(search);
  if (r instanceof Response) return r;
  return json(200, { metric: describe(metric), timezone: TIMEZONE, from: r.from, to: r.to, days: await healthDaily(db, userId, metric, r), note: OVERLAP_NOTE });
}

/** GET /v1/music/summary?from=&to= */
export async function handleMusicSummary(request: Request, db: D1Database, userId: string): Promise<Response> {
  const search = params(request, ["from", "to"]);
  if (search instanceof Response) return search;
  const r = range(search);
  if (r instanceof Response) return r;
  const [days, artists, tracks] = await Promise.all([
    musicDaily(db, userId, r),
    topArtists(db, userId, { from: r.fromMs, to: r.toMs }, TOP_LIMIT),
    topTracks(db, userId, r, TOP_LIMIT),
  ]);
  return json(200, {
    timezone: TIMEZONE,
    from: r.from,
    to: r.to,
    totals: { plays: days.reduce((n, d) => n + d.plays, 0), estimatedHours: Math.round(days.reduce((n, d) => n + d.estimatedHours, 0) * 100) / 100 },
    days,
    topArtists: artists.map((a) => ({ artist: a.artist, plays: a.plays })),
    topTracks: tracks,
    note: MUSIC_NOTE,
  });
}

/** GET /v1/insights?from=&to=: same-day correlations computed here; never causal claims. */
export async function handleInsights(request: Request, db: D1Database, userId: string): Promise<Response> {
  const search = params(request, ["from", "to"]);
  if (search instanceof Response) return search;
  const r = range(search);
  if (r instanceof Response) return r;
  const steps = metricById("step_count")!;
  const sleep = metricById("sleep_analysis")!;
  const [music, stepDays, sleepDays] = await Promise.all([musicDaily(db, userId, r), healthDaily(db, userId, steps, r), healthDaily(db, userId, sleep, r)]);

  // Days with no plays are treated as missing, so an unsynced period cannot pose as zero listening.
  type Series = { id: string; label: string; unit: string | null; values: (number | null)[] };
  const series: Record<"music" | "steps" | "sleep", Series> = {
    music: { id: "listening_hours", label: "Listening hours (estimated)", unit: "h", values: music.map((d) => (d.plays > 0 ? d.estimatedHours : null)) },
    steps: { id: steps.id, label: steps.label, unit: steps.unit, values: stepDays.map((d) => d.value) },
    sleep: { id: sleep.id, label: "Sleep ending that day", unit: "min", values: sleepDays.map((d) => d.value) },
  };
  const pair = (id: string, x: Series, y: Series) => {
    const points = r.days.map((date, i) => ({ date, x: x.values[i] ?? null, y: y.values[i] ?? null }));
    return { id, x: { id: x.id, label: x.label, unit: x.unit }, y: { id: y.id, label: y.label, unit: y.unit }, ...pearson(points), points };
  };
  return json(200, {
    timezone: TIMEZONE,
    from: r.from,
    to: r.to,
    pairs: [pair("music_vs_steps", series.music, series.steps), pair("music_vs_sleep", series.music, series.sleep), pair("steps_vs_sleep", series.steps, series.sleep)],
    note: `Correlation across days, not causation. ${MUSIC_NOTE} ${OVERLAP_NOTE}`,
  });
}
