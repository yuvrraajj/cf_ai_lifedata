import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, validateEvent, type CanonicalEvent } from "../src/core/event.js";

const valid: CanonicalEvent = {
  source: "mock",
  type: "steps",
  externalId: "x-1",
  startAt: 1_700_000_000_000,
  endAt: null,
  value: 10,
  unit: "count",
  payload: {},
  schemaVer: SCHEMA_VERSION,
};

describe("validateEvent", () => {
  it("accepts a valid event", () => {
    expect(validateEvent(valid)).toEqual([]);
  });

  it("rejects empty ids and types", () => {
    expect(validateEvent({ ...valid, externalId: "", type: "" })).toEqual([
      "type: empty",
      "externalId: empty",
    ]);
  });

  it("rejects end before start", () => {
    expect(validateEvent({ ...valid, endAt: valid.startAt - 1 })).toContain("endAt: must be >= startAt");
  });

  it("rejects non-finite values and non-integer timestamps", () => {
    expect(validateEvent({ ...valid, value: Number.NaN })).toContain("value: not finite");
    expect(validateEvent({ ...valid, startAt: 1.5 })).toContain("startAt: must be positive epoch ms");
  });

  it("rejects oversized payloads", () => {
    const payload = { blob: "x".repeat(20_000) };
    expect(validateEvent({ ...valid, payload })).toContain("payload: too large");
  });
});
