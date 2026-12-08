import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "../src/api/router.js";
import { normalizeAppleHealthSample } from "../src/connectors/apple-health.js";
import { istDate, istMidnight, parseDayRange } from "../src/core/days.js";
import type { CanonicalEvent } from "../src/core/event.js";
import { pearson } from "../src/core/insights.js";
import { upsertEvents } from "../src/db/events.js";
import { createTestDb, type TestDb } from "./helpers/db.js";

const TOKEN = "synthetic-owner-token";
// 17:30 IST on 2026-11-10.
const NOW = Date.parse("2026-11-10T12:00:00Z");
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});

const health = (sample: Record<string, unknown>): CanonicalEvent => {
  const [event] = normalizeAppleHealthSample({ source: "Synthetic", ...sample });
  if (!event) throw new Error("invalid synthetic sample");
  return event;
};
const play = (id: string, iso: string, trackId: string): CanonicalEvent => ({
  source: "spotify",
  type: "track_play",
  externalId: id,
  startAt: Date.parse(iso),
  endAt: null,
  value: 1800,
  unit: "s",
  payload: { trackId, trackName: `Track ${trackId}`, artistNames: ["Synthetic Artist"] },
  schemaVer: 1,
});

beforeEach(async () => {
  await t.db.prepare("DELETE FROM events").run();
  await upsertEvents(
    t.db,
    "owner",
    [
      // 23:59 IST on Nov 9 and 00:01 IST on Nov 10: one minute apart, different days.
      health({ type: "Steps", startDate: "2026-11-09T18:29:00Z", value: 100, unit: "count" }),
      health({ type: "Steps", startDate: "2026-11-09T18:31:00Z", value: 50, unit: "count" }),
      health({ type: "Heart Rate", startDate: "2026-11-10T03:00:00Z", value: 60 }),
      health({ type: "Heart Rate", startDate: "2026-11-10T04:00:00Z", value: 80 }),
      health({ type: "Weight", startDate: "2026-11-10T02:00:00Z", value: 70, unit: "kg" }),
      health({ type: "Weight", startDate: "2026-11-10T05:00:00Z", value: 69.5, unit: "kg" }),
      // 23:00 Nov 9 to 03:00 Nov 10 IST: counts for Nov 10, the day it ends.
      health({ type: "Sleep Analysis", startDate: "2026-11-09T17:30:00Z", endDate: "2026-11-09T21:30:00Z", value: "Asleep Core" }),
      health({ type: "Sleep Analysis", startDate: "2026-11-09T21:30:00Z", endDate: "2026-11-09T21:40:00Z", value: "Awake" }),
      play("p1", "2026-11-10T03:00:00Z", "t1"),
      play("p2", "2026-11-10T04:00:00Z", "t1"),
    ],
    NOW,
  );
  await upsertEvents(t.db, "someone-else", [health({ type: "Steps", startDate: "2026-11-10T03:00:00Z", value: 9999, unit: "count" })], NOW);
});

const get = async (path: string, auth: string | null = `Bearer ${TOKEN}`) => {
  const headers = new Headers();
  if (auth) headers.set("authorization", auth);
  return (await handleApi(new Request(`https://example.test${path}`, { headers }), { API_TOKEN: TOKEN, DB: t.db }, NOW)) as Response;
};
const body = async <T>(path: string) => {
  const res = await get(path);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

type Daily = { days: { date: string; value: number | null; count: number; min: number | null; max: number | null; stages: Record<string, number> | null }[] };

describe("IST day helpers", () => {
  it("maps instants to India dates and validates ranges", () => {
    expect(istDate(Date.parse("2026-11-09T18:29:59Z"))).toBe("2026-11-09");
    expect(istDate(Date.parse("2026-11-09T18:30:00Z"))).toBe("2026-11-10");
    expect(istMidnight("2026-11-10")).toBe(Date.parse("2026-11-09T18:30:00Z"));
    expect(istMidnight("2026-02-30")).toBeNull();
    expect(parseDayRange("2026-11-10", "2026-11-09")).toEqual({ ok: false, error: "to_before_from" });
    expect(parseDayRange("2025-01-01", "2026-12-31")).toEqual({ ok: false, error: "range_too_long_max_400_days" });
  });
});

describe("pearson", () => {
  it("returns r only with enough varied days", () => {
    const line = Array.from({ length: 7 }, (_, i) => ({ x: i, y: i * 2 + 1 }));
    expect(pearson(line)).toEqual({ r: 1, n: 7 });
    expect(pearson(line.map((p) => ({ x: p.x, y: -p.y })))).toEqual({ r: -1, n: 7 });
    expect(pearson(line.slice(0, 6))).toEqual({ r: null, n: 6, reason: "insufficient_days" });
    expect(pearson(line.map((p) => ({ x: p.x, y: 5 })))).toEqual({ r: null, n: 7, reason: "no_variation" });
    expect(pearson([...line, { x: null, y: 3 }, { x: 4, y: null }]).n).toBe(7);
  });
});

describe("GET /v1/metrics/daily", () => {
  it("buckets sums by IST day, excludes other users and leaves empty days null", async () => {
    const r = await body<Daily>("/v1/metrics/daily?metric=step_count&from=2026-11-08&to=2026-11-10");
    expect(r.days.map((d) => [d.date, d.value, d.count])).toEqual([
      ["2026-11-08", null, 0],
      ["2026-11-09", 100, 1],
      ["2026-11-10", 50, 1],
    ]);
  });

  it("returns average, min and max for heart rate, and the latest weight", async () => {
    const hr = await body<Daily>("/v1/metrics/daily?metric=heart_rate&from=2026-11-10&to=2026-11-10");
    expect(hr.days[0]).toMatchObject({ value: 70, min: 60, max: 80, count: 2 });
    const weight = await body<Daily>("/v1/metrics/daily?metric=body_mass&from=2026-11-10&to=2026-11-10");
    expect(weight.days[0]).toMatchObject({ value: 69.5, count: 2 });
  });

  it("attributes sleep to the day it ends and totals only asleep stages", async () => {
    const r = await body<Daily>("/v1/metrics/daily?metric=sleep_analysis&from=2026-11-09&to=2026-11-10");
    expect(r.days[0]).toMatchObject({ date: "2026-11-09", value: null });
    expect(r.days[1]).toMatchObject({ date: "2026-11-10", value: 240, stages: { asleep_core: 240, awake: 10 } });
  });

  it("rejects bad input and missing credentials", async () => {
    expect((await get("/v1/metrics/daily?metric=step_count&from=2026-11-10&to=2026-11-10", null)).status).toBe(401);
    expect((await get("/v1/metrics/daily?metric=nope&from=2026-11-10&to=2026-11-10")).status).toBe(400);
    expect((await get("/v1/metrics/daily?metric=step_count&from=2026-11-10")).status).toBe(400);
    expect((await get("/v1/metrics/daily?metric=step_count&from=2026-11-10&to=2026-11-10&userId=x")).status).toBe(400);
    expect((await get("/v1/metrics/daily?metric=step_count&from=2024-01-01&to=2026-11-10")).status).toBe(400);
  });
});

describe("dashboard summaries", () => {
  it("lists every metric with when it last received data", async () => {
    const r = await body<{ metrics: { id: string; lastSampleAt: number | null }[] }>("/v1/metrics");
    expect(r.metrics.find((m) => m.id === "step_count")?.lastSampleAt).toBe(Date.parse("2026-11-09T18:31:00Z"));
    expect(r.metrics.find((m) => m.id === "workout")?.lastSampleAt).toBeNull();
    expect(r.metrics).toHaveLength(8);
  });

  it("overview reports today in IST, 7-day series, music and status", async () => {
    const r = await body<{
      today: string;
      health: { id: string; today: number | null; average: number | null; days: unknown[]; lastSampleAt: number | null }[];
      music: { today: { plays: number; estimatedHours: number } };
      appleHealth: { lastUploadAt: number | null };
    }>("/v1/dashboard/overview");
    expect(r.today).toBe("2026-11-10");
    const steps = r.health.find((m) => m.id === "step_count")!;
    expect(steps).toMatchObject({ today: 50, average: 75, lastSampleAt: Date.parse("2026-11-09T18:31:00Z") });
    expect(steps.days).toHaveLength(7);
    expect(r.health.find((m) => m.id === "workout")).toMatchObject({ today: null, average: null, lastSampleAt: null });
    expect(r.music.today).toMatchObject({ plays: 2, estimatedHours: 1 });
    expect(r.appleHealth.lastUploadAt).toBeNull();
  });

  it("music summary returns totals and top tracks and artists", async () => {
    const r = await body<{ totals: unknown; topTracks: unknown[]; topArtists: unknown[] }>("/v1/music/summary?from=2026-11-10&to=2026-11-10");
    expect(r.totals).toEqual({ plays: 2, estimatedHours: 1 });
    expect(r.topTracks).toEqual([{ trackId: "t1", trackName: "Track t1", artist: "Synthetic Artist", plays: 2 }]);
    expect(r.topArtists).toEqual([{ artist: "Synthetic Artist", plays: 2 }]);
  });

  it("insights pair same-day series and refuse a correlation with too few days", async () => {
    const r = await body<{ pairs: { id: string; r: number | null; n: number; reason?: string; points: unknown[] }[] }>("/v1/insights?from=2026-11-04&to=2026-11-10");
    expect(r.pairs.map((p) => p.id)).toEqual(["music_vs_steps", "music_vs_sleep", "steps_vs_sleep"]);
    expect(r.pairs[0]).toMatchObject({ r: null, n: 1, reason: "insufficient_days" });
    expect(r.pairs[0]!.points).toHaveLength(7);
  });
});
