import { SCHEMA_VERSION, type CanonicalEvent } from "../core/event.js";
import { metricForType, sleepStage, slug, unitFactor } from "../core/health-metrics.js";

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

export type SampleRejection =
  | "not_an_object"
  | "invalid_type"
  | "invalid_start_date"
  | "invalid_end_date"
  | "missing_end_date"
  | "invalid_value"
  | "missing_value"
  | "invalid_unit"
  | "invalid_sleep_stage";

export type SampleResult = { ok: true; event: CanonicalEvent } | { ok: false; reason: SampleRejection };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const clipped = (value: string) => value.slice(0, MAX_LABEL);
const field = (raw: Record<string, unknown>, snake: string, camel: string): unknown => raw[snake] ?? raw[camel];
const absent = (value: unknown) => value === null || value === undefined;
const round = (value: number) => Math.round(value * 1e6) / 1e6;

function dateMs(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string" || value.length > 64) return null;
  const parsed = Date.parse(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function sampleType(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_LABEL) return null;
  const s = slug(value);
  const canonical = metricForType(s)?.id ?? s;
  return TYPE.test(canonical) ? canonical : null;
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 32) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Maps one Shortcut Health sample into a canonical event, or a machine-readable reason it was rejected. */
export function parseAppleHealthSample(raw: unknown): SampleResult {
  if (!isObject(raw)) return { ok: false, reason: "not_an_object" };
  const type = sampleType(raw["type"]);
  if (!type) return { ok: false, reason: "invalid_type" };
  const startAt = dateMs(field(raw, "start_date", "startDate"));
  if (startAt === null) return { ok: false, reason: "invalid_start_date" };

  const endDate = field(raw, "end_date", "endDate");
  const endAt = absent(endDate) ? null : dateMs(endDate);
  if (!absent(endDate) && (endAt === null || endAt < startAt)) return { ok: false, reason: "invalid_end_date" };

  const metric = metricForType(type);
  const rawUnit = typeof raw["unit"] === "string" && raw["unit"].length > 0 && raw["unit"].length <= 32 ? raw["unit"] : null;
  let value: number | null;
  let unit: string | null;
  let category: string | null = null;

  if (metric?.aggregation === "sleep") {
    if (endAt === null) return { ok: false, reason: "missing_end_date" };
    category = sleepStage(raw["value"]);
    if (!category) return { ok: false, reason: "invalid_sleep_stage" };
    value = null;
    unit = null;
  } else if (metric?.aggregation === "workout") {
    if (endAt === null) return { ok: false, reason: "missing_end_date" };
    value = round((endAt - startAt) / 60_000);
    unit = metric.unit;
  } else {
    value = absent(raw["value"]) ? null : numericValue(raw["value"]);
    if (!absent(raw["value"]) && value === null) return { ok: false, reason: "invalid_value" };
    if (metric) {
      if (value === null) return { ok: false, reason: "missing_value" };
      const factor = unitFactor(metric, rawUnit);
      if (factor === null) return { ok: false, reason: "invalid_unit" };
      value = round(value * factor);
      unit = metric.unit;
    } else {
      unit = rawUnit;
    }
  }

  const sourceName = typeof raw["source"] === "string" && raw["source"].length > 0 ? clipped(raw["source"]) : null;
  const name = typeof raw["name"] === "string" && raw["name"].length > 0 ? clipped(raw["name"]) : null;
  const durationMs = endAt === null ? null : endAt - startAt;

  // Shortcuts exposes no sample UUID; identical samples share this fallback key.
  const externalId = [type, startAt, endAt ?? "instant", category ?? value ?? "null", unit ?? "", sourceName ?? ""].join(":");
  return {
    ok: true,
    event: {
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
        ...(category ? { category } : {}),
      },
      schemaVer: SCHEMA_VERSION,
    },
  };
}

export function normalizeAppleHealthSample(raw: unknown): CanonicalEvent[] {
  const result = parseAppleHealthSample(raw);
  return result.ok ? [result.event] : [];
}
