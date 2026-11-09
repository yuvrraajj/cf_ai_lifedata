export const SOURCES = ["spotify", "hevy", "apple_health", "gcal", "mock"] as const;
export type SourceId = (typeof SOURCES)[number];

export const SCHEMA_VERSION = 1;
export const MAX_PAYLOAD_BYTES = 16_384;

/** Output of a normalizer. `ingestedAt` and `userId` are added by the store, so normalizers stay pure. */
export interface CanonicalEvent {
  source: SourceId;
  type: string;
  externalId: string;
  startAt: number;
  endAt: number | null;
  value: number | null;
  unit: string | null;
  payload: Record<string, unknown>;
  schemaVer: number;
}

export function validateEvent(e: CanonicalEvent): string[] {
  const errors: string[] = [];
  if (!SOURCES.includes(e.source)) errors.push("source: unknown");
  if (e.type.length === 0) errors.push("type: empty");
  if (e.externalId.length === 0) errors.push("externalId: empty");
  if (!Number.isSafeInteger(e.startAt) || e.startAt <= 0) errors.push("startAt: must be positive epoch ms");
  if (e.endAt !== null && (!Number.isSafeInteger(e.endAt) || e.endAt < e.startAt)) {
    errors.push("endAt: must be >= startAt");
  }
  if (e.value !== null && !Number.isFinite(e.value)) errors.push("value: not finite");
  if (new TextEncoder().encode(JSON.stringify(e.payload)).length > MAX_PAYLOAD_BYTES) {
    errors.push("payload: too large");
  }
  return errors;
}
