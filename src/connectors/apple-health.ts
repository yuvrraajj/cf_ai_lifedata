import { SCHEMA_VERSION, type CanonicalEvent } from "../core/event.js";

const MAX_LABEL = 120;
const TYPE = /^[a-z][a-z0-9_]{0,63}$/;

export interface AppleHealthSample {
  name?: unknown;
  source?: unknown;
  duration?: unknown;
  end_date?: unknown;
  start_date?: unknown;
  unit?: unknown;
  value?: unknown;
  type?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const clipped = (value: string) => value.slice(0, MAX_LABEL);
const field = (raw: Record<string, unknown>, snake: string, camel: string): unknown => raw[snake] ?? raw[camel];

function dateMs(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string" || value.length > 64) return null;
  const parsed = Date.parse(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function sampleType(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_LABEL) return null;
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!slug) return null;
  const normalized = slug === "step" || slug === "steps" ? "step_count" : slug;
  return TYPE.test(normalized) ? normalized : null;
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.length === 0 || value.length > 32) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Maps Shortcuts' explicitly selected Health Sample details into one minimal canonical event. */
export function normalizeAppleHealthSample(raw: unknown): CanonicalEvent[] {
  if (!isObject(raw)) return [];
  const type = sampleType(raw["type"]);
  const startDate = field(raw, "start_date", "startDate");
  const endDate = field(raw, "end_date", "endDate");
  const startAt = dateMs(startDate);
  if (!type || startAt === null) return [];

  const endAt = endDate === null || endDate === undefined ? null : dateMs(endDate);
  if (endDate !== null && endDate !== undefined && (endAt === null || endAt < startAt)) return [];
  const value = raw["value"] === null || raw["value"] === undefined ? null : numericValue(raw["value"]);
  if (raw["value"] !== null && raw["value"] !== undefined && value === null) return [];
  const unit = typeof raw["unit"] === "string" && raw["unit"].length > 0 && raw["unit"].length <= 32 ? raw["unit"] : null;
  const sourceName = typeof raw["source"] === "string" && raw["source"].length > 0 ? clipped(raw["source"]) : null;
  const name = typeof raw["name"] === "string" && raw["name"].length > 0 ? clipped(raw["name"]) : null;
  const durationMs = endAt === null ? null : endAt - startAt;

  // Shortcuts exposes no sample UUID in the inspected detail list; identical samples can share this fallback key.
  const externalId = [type, startAt, endAt ?? "instant", value ?? "null", unit ?? "", sourceName ?? ""].join(":");
  return [
    {
      source: "apple_health",
      type,
      externalId,
      startAt,
      endAt,
      value,
      unit,
      payload: {
        ...(name ? { name } : {}),
        ...(sourceName ? { sourceName } : {}),
        ...(durationMs !== null ? { durationMs } : {}),
      },
      schemaVer: SCHEMA_VERSION,
    },
  ];
}
