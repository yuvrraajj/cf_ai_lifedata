import { describe, expect, it } from "vitest";
import { normalizeAppleHealthSample, parseAppleHealthSample } from "../src/connectors/apple-health.js";
import { validateEvent } from "../src/core/event.js";

const sample = {
  name: "Steps",
  source: "Synthetic Watch",
  duration: "1 day",
  start_date: "2026-11-09T08:00:00.000Z",
  end_date: "2026-11-09T08:01:00.000Z",
  unit: "count",
  value: 22,
  type: "Steps",
};

describe("normalizeAppleHealthSample", () => {
  it("maps the selected Shortcut details into a canonical step-count event", () => {
    const [event] = normalizeAppleHealthSample(sample);
    expect(event).toEqual({
      source: "apple_health",
      type: "step_count",
      externalId: `step_count:${Date.parse("2026-11-09T08:00:00.000Z")}:${Date.parse("2026-11-09T08:01:00.000Z")}:22:count:Synthetic Watch`,
      startAt: Date.parse("2026-11-09T08:00:00.000Z"),
      endAt: Date.parse("2026-11-09T08:01:00.000Z"),
      value: 22,
      unit: "count",
      payload: { name: "Steps", sourceName: "Synthetic Watch", durationMs: 60_000 },
      schemaVer: 1,
    });
    expect(validateEvent(event!)).toEqual([]);
  });

  it("accepts epoch-millisecond dates and numeric strings from a Shortcut dictionary", () => {
    const [event] = normalizeAppleHealthSample({ ...sample, start_date: 1_798_000_000_000, end_date: 1_798_000_001_000, value: "22" });
    expect(event).toMatchObject({ startAt: 1_798_000_000_000, endAt: 1_798_000_001_000, value: 22 });
  });

  it("uses a deterministic fallback id from type, dates, value, unit and source", () => {
    expect(normalizeAppleHealthSample(sample)[0]?.externalId).toBe(normalizeAppleHealthSample(sample)[0]?.externalId);
    expect(normalizeAppleHealthSample({ ...sample, value: 23 })[0]?.externalId).not.toBe(normalizeAppleHealthSample(sample)[0]?.externalId);
  });

  it("does not depend on wall-clock time or randomness", () => {
    const first = normalizeAppleHealthSample(sample);
    const second = normalizeAppleHealthSample(sample);
    expect(first).toEqual(second);
  });

  it("skips missing or malformed required fields", () => {
    for (const bad of [null, [], {}, { ...sample, type: "" }, { ...sample, start_date: "yesterday" }, { ...sample, end_date: "2026-11-08T00:00:00Z" }, { ...sample, value: "not a number" }]) {
      expect(normalizeAppleHealthSample(bad)).toEqual([]);
    }
  });

  it("handles an instant sample of an unregistered type with no end date or value", () => {
    const [event] = normalizeAppleHealthSample({ type: "Synthetic Marker", start_date: "2026-11-09T08:00:00Z", value: null, end_date: null });
    expect(event).toMatchObject({ type: "synthetic_marker", endAt: null, value: null, unit: null });
    expect(event?.payload).toEqual({});
  });
});

describe("registered Health metrics", () => {
  const at = "2026-11-09T08:00:00Z";
  const until = "2026-11-09T08:30:00Z";

  it("maps Shortcut labels to canonical types and converts units", () => {
    expect(parseAppleHealthSample({ type: "Walking + Running Distance", startDate: at, endDate: until, value: "1.5", unit: "km" })).toMatchObject({
      ok: true,
      event: { type: "walking_running_distance", value: 1500, unit: "m" },
    });
    expect(parseAppleHealthSample({ type: "Active Energy", startDate: at, value: 100, unit: "kJ" })).toMatchObject({ ok: true, event: { type: "active_energy", unit: "kcal", value: 23.900574 } });
    expect(parseAppleHealthSample({ type: "Weight", startDate: at, value: 154, unit: "lb" })).toMatchObject({ ok: true, event: { type: "body_mass", unit: "kg", value: 69.853225 } });
    expect(parseAppleHealthSample({ type: "Resting Heart Rate", startDate: at, value: 58, unit: "count/min" })).toMatchObject({ ok: true, event: { type: "resting_heart_rate", value: 58 } });
    expect(parseAppleHealthSample({ type: "Heart Rate", startDate: at, value: 72 })).toMatchObject({ ok: true, event: { type: "heart_rate", unit: "count/min" } });
  });

  it("rejects units that would silently mix scales, and known metrics without a value", () => {
    expect(parseAppleHealthSample({ type: "Walking + Running Distance", startDate: at, value: 1 })).toEqual({ ok: false, reason: "invalid_unit" });
    expect(parseAppleHealthSample({ type: "Active Energy", startDate: at, value: 1, unit: "furlongs" })).toEqual({ ok: false, reason: "invalid_unit" });
    expect(parseAppleHealthSample({ type: "Heart Rate", startDate: at, value: null })).toEqual({ ok: false, reason: "missing_value" });
    expect(parseAppleHealthSample({ type: "Steps", startDate: "soon", value: 1 })).toEqual({ ok: false, reason: "invalid_start_date" });
  });

  it("stores sleep stages as categories with no numeric value", () => {
    const result = parseAppleHealthSample({ type: "Sleep Analysis", startDate: at, endDate: until, value: "Asleep Core", source: "Synthetic Watch" });
    expect(result).toMatchObject({ ok: true, event: { type: "sleep_analysis", value: null, unit: null, payload: { category: "asleep_core", durationMs: 1_800_000 } } });
    expect(result.ok && result.event.externalId).toContain(":asleep_core:");
    expect(parseAppleHealthSample({ type: "Sleep", startDate: at, endDate: until, value: "REM" })).toMatchObject({ ok: true, event: { payload: { category: "asleep_rem" } } });
    expect(parseAppleHealthSample({ type: "Sleep Analysis", startDate: at, endDate: until, value: "Dreaming" })).toEqual({ ok: false, reason: "invalid_sleep_stage" });
    expect(parseAppleHealthSample({ type: "Sleep Analysis", startDate: at, value: "Awake" })).toEqual({ ok: false, reason: "missing_end_date" });
  });

  it("stores workouts as minutes with the activity name kept", () => {
    expect(parseAppleHealthSample({ type: "Workout", name: "Running", startDate: at, endDate: until })).toMatchObject({
      ok: true,
      event: { type: "workout", value: 30, unit: "min", payload: { name: "Running" } },
    });
  });
});
