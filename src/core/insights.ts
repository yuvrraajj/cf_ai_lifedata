export type Correlation =
  | { r: number; n: number }
  | { r: null; n: number; reason: "insufficient_days" | "no_variation" };

export const MIN_CORRELATION_DAYS = 7;

/** Pearson correlation over days where both series have a value. */
export function pearson(pairs: readonly { x: number | null; y: number | null }[]): Correlation {
  const both = pairs.filter((p): p is { x: number; y: number } => p.x !== null && p.y !== null);
  const n = both.length;
  if (n < MIN_CORRELATION_DAYS) return { r: null, n, reason: "insufficient_days" };
  const mx = both.reduce((s, p) => s + p.x, 0) / n;
  const my = both.reduce((s, p) => s + p.y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const p of both) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
  }
  if (sxx === 0 || syy === 0) return { r: null, n, reason: "no_variation" };
  return { r: Math.round((sxy / Math.sqrt(sxx * syy)) * 100) / 100, n };
}
