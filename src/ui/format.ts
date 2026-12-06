const number = (v: number, digits = 0) => v.toLocaleString("en-IN", { maximumFractionDigits: digits });

export function minutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = Math.round(total % 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** Display a value in the canonical unit the API returns. */
export function formatValue(value: number | null | undefined, unit: string | null): string {
  if (value === null || value === undefined) return "—";
  switch (unit) {
    case "count":
      return number(value);
    case "m":
      return value >= 1000 ? `${number(value / 1000, 2)} km` : `${number(value)} m`;
    case "kcal":
      return `${number(value)} kcal`;
    case "count/min":
      return `${number(value)} bpm`;
    case "kg":
      return `${number(value, 1)} kg`;
    case "min":
      return minutes(value);
    case "h":
      return `${number(value, 1)} h`;
    default:
      return unit ? `${number(value, 1)} ${unit}` : number(value, 1);
  }
}

export function shortDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function relativeTime(ms: number | null, now = Date.now()): string {
  if (ms === null) return "never";
  const minutesAgo = Math.round((now - ms) / 60_000);
  if (minutesAgo < 1) return "just now";
  if (minutesAgo < 60) return `${minutesAgo} min ago`;
  const hours = Math.round(minutesAgo / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}
