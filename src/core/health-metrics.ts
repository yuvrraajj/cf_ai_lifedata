export type Aggregation = "sum" | "stats" | "latest" | "sleep" | "workout";

export interface HealthMetric {
  id: string;
  label: string;
  aggregation: Aggregation;
  /** Canonical unit stored on events; null only for sleep, whose stages are categories. */
  unit: string | null;
  aliases: readonly string[];
  /** Accepted input units (normalized key) to a multiplier into `unit`. */
  units: Readonly<Record<string, number>>;
  unitRequired: boolean;
  valueRequired: boolean;
}

const COUNT_PER_MIN = { "count/min": 1, bpm: 1, "beats/min": 1, "count/s": 60 } as const;

// Shortcut type labels, unit strings and sleep values are UNVERIFIED beyond Steps; aliases are deliberately broad.
export const HEALTH_METRICS: readonly HealthMetric[] = [
  { id: "step_count", label: "Steps", aggregation: "sum", unit: "count", aliases: ["step", "steps", "step_count"], units: { count: 1, steps: 1 }, unitRequired: false, valueRequired: true },
  {
    id: "active_energy",
    label: "Active energy",
    aggregation: "sum",
    unit: "kcal",
    aliases: ["active_energy", "active_energy_burned", "active_calories"],
    // Health displays kilocalories as "Cal".
    units: { kcal: 1, cal: 1, kilocalories: 1, kj: 0.239005736 },
    unitRequired: true,
    valueRequired: true,
  },
  {
    id: "walking_running_distance",
    label: "Walking + running distance",
    aggregation: "sum",
    unit: "m",
    aliases: ["walking_running_distance", "distance_walking_running", "walking_and_running_distance"],
    units: { m: 1, km: 1000, mi: 1609.344, ft: 0.3048, yd: 0.9144 },
    unitRequired: true,
    valueRequired: true,
  },
  { id: "heart_rate", label: "Heart rate", aggregation: "stats", unit: "count/min", aliases: ["heart_rate"], units: COUNT_PER_MIN, unitRequired: false, valueRequired: true },
  { id: "resting_heart_rate", label: "Resting heart rate", aggregation: "stats", unit: "count/min", aliases: ["resting_heart_rate"], units: COUNT_PER_MIN, unitRequired: false, valueRequired: true },
  {
    id: "body_mass",
    label: "Body weight",
    aggregation: "latest",
    unit: "kg",
    aliases: ["body_mass", "weight", "body_weight"],
    units: { kg: 1, g: 0.001, lb: 0.45359237, lbs: 0.45359237, st: 6.35029318 },
    unitRequired: true,
    valueRequired: true,
  },
  { id: "sleep_analysis", label: "Sleep", aggregation: "sleep", unit: null, aliases: ["sleep", "sleep_analysis"], units: {}, unitRequired: false, valueRequired: false },
  { id: "workout", label: "Workouts", aggregation: "workout", unit: "min", aliases: ["workout", "workouts"], units: {}, unitRequired: false, valueRequired: false },
];

export const HEALTH_METRIC_IDS = HEALTH_METRICS.map((m) => m.id) as [string, ...string[]];

const BY_ALIAS = new Map(HEALTH_METRICS.flatMap((m) => m.aliases.map((a) => [a, m] as const)));
const BY_ID = new Map(HEALTH_METRICS.map((m) => [m.id, m]));

export function metricForType(slug: string): HealthMetric | undefined {
  return BY_ALIAS.get(slug);
}

export function metricById(id: string): HealthMetric | undefined {
  return BY_ID.get(id);
}

export const SLEEP_STAGES = ["in_bed", "awake", "asleep_unspecified", "asleep_core", "asleep_deep", "asleep_rem"] as const;
export type SleepStage = (typeof SLEEP_STAGES)[number];
export const ASLEEP_STAGES: readonly SleepStage[] = ["asleep_unspecified", "asleep_core", "asleep_deep", "asleep_rem"];

const SLEEP_ALIASES: Record<string, SleepStage> = {
  in_bed: "in_bed",
  inbed: "in_bed",
  awake: "awake",
  asleep: "asleep_unspecified",
  asleep_unspecified: "asleep_unspecified",
  unspecified: "asleep_unspecified",
  core: "asleep_core",
  asleep_core: "asleep_core",
  deep: "asleep_deep",
  asleep_deep: "asleep_deep",
  rem: "asleep_rem",
  asleep_rem: "asleep_rem",
};

export function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function sleepStage(value: unknown): SleepStage | null {
  return typeof value === "string" && value.length <= 40 ? (SLEEP_ALIASES[slug(value)] ?? null) : null;
}

/** Multiplier into the metric's canonical unit, or null when the unit is not accepted. */
export function unitFactor(metric: HealthMetric, unit: string | null): number | null {
  if (unit === null) return metric.unitRequired ? null : 1;
  return metric.units[unit.trim().toLowerCase()] ?? null;
}
