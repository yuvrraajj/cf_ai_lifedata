import { describe, expect, it } from "vitest";
import { normalizeAppleHealthSample } from "../src/connectors/apple-health.js";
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

  it("handles an instant sample with no end date or value", () => {
    const [event] = normalizeAppleHealthSample({ type: "Heart Rate", start_date: "2026-11-09T08:00:00Z", value: null, end_date: null });
    expect(event).toMatchObject({ type: "heart_rate", endAt: null, value: null, unit: null });
    expect(event?.payload).toEqual({});
  });
});
