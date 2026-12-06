/** Fixed Asia/Kolkata offset; IST has no daylight saving, so a constant offset is exact. */
export const IST_OFFSET_MS = 19_800_000;
export const TIMEZONE = "Asia/Kolkata";
export const DAY_MS = 86_400_000;
export const MAX_DAYS = 400;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function istDate(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Epoch ms of IST midnight starting `date`, or null when it is not a real calendar date. */
export function istMidnight(date: string): number | null {
  if (!DAY.test(date)) return null;
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(utc) || new Date(utc).toISOString().slice(0, 10) !== date) return null;
  return utc - IST_OFFSET_MS;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export interface DayRange {
  from: string;
  to: string;
  /** Inclusive epoch ms of IST midnight on `from`. */
  fromMs: number;
  /** Exclusive epoch ms of IST midnight after `to`. */
  toMs: number;
  days: string[];
}

export function parseDayRange(from: string | null, to: string | null): { ok: true; range: DayRange } | { ok: false; error: string } {
  if (from === null || to === null) return { ok: false, error: "from_and_to_required" };
  const fromMs = istMidnight(from);
  const toStart = istMidnight(to);
  if (fromMs === null || toStart === null) return { ok: false, error: "invalid_date" };
  if (toStart < fromMs) return { ok: false, error: "to_before_from" };
  const count = Math.round((toStart - fromMs) / DAY_MS) + 1;
  if (count > MAX_DAYS) return { ok: false, error: `range_too_long_max_${MAX_DAYS}_days` };
  return { ok: true, range: { from, to, fromMs, toMs: toStart + DAY_MS, days: Array.from({ length: count }, (_, i) => addDays(from, i)) } };
}

export function lastDays(now: number, count: number): DayRange {
  const to = istDate(now);
  const result = parseDayRange(addDays(to, -(count - 1)), to);
  if (!result.ok) throw new Error(result.error);
  return result.range;
}
