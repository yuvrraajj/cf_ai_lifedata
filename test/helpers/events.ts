import { SCHEMA_VERSION, type CanonicalEvent } from "../../src/core/event.js";

export const T0 = 1_700_000_000_000;

export function ev(i: number, over: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return {
    source: "mock",
    type: "steps",
    externalId: `e-${String(i).padStart(5, "0")}`,
    startAt: T0 + i * 60_000,
    endAt: null,
    value: i,
    unit: "count",
    payload: { synthetic: true },
    schemaVer: SCHEMA_VERSION,
    ...over,
  };
}
