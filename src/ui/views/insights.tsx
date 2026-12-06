import { useState } from "react";
import { useApi, type Insights } from "../api";
import { ScatterPlot } from "../charts/charts";
import { Card, EmptyState, ErrorState, Loading, Note, Segmented } from "../components";
import { rangeQuery } from "../components";

const RANGES = [30, 90] as const;

/** Plain-language strength for a correlation coefficient. */
export function describeCorrelation(r: number): string {
  const size = Math.abs(r);
  const strength = size < 0.2 ? "No clear" : size < 0.4 ? "Weak" : size < 0.7 ? "Moderate" : "Strong";
  if (strength === "No clear") return "No clear relationship";
  return `${strength} ${r > 0 ? "positive" : "negative"} relationship`;
}

const REASON: Record<string, string> = {
  insufficient_days: "Not enough days with both values yet (needs 7).",
  no_variation: "One of the values didn’t change, so no relationship can be measured.",
};

export function InsightsView() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const { data, error, loading, reload } = useApi<Insights>(`/v1/insights?${rangeQuery(days)}`);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Note>Each dot is one day. These show patterns, not causes.</Note>
        <Segmented label="Date range" options={RANGES} value={days} onChange={setDays} format={(d) => `${d} days`} />
      </div>
      {loading && !data ? (
        <Loading />
      ) : error || !data ? (
        <ErrorState error={error ?? "no_data"} onRetry={reload} />
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            {data.pairs.map((p) => {
              const points = p.points.filter((pt): pt is { date: string; x: number; y: number } => pt.x !== null && pt.y !== null);
              return (
                <Card key={p.id} title={`${p.x.label} vs ${p.y.label}`}>
                  <div className="mb-2 text-sm text-kumo-default">
                    {p.r === null ? REASON[p.reason ?? ""] : `${describeCorrelation(p.r)} (r = ${p.r.toFixed(2)})`}
                  </div>
                  <div className="mb-2 text-xs text-kumo-inactive">{p.n} days with both values</div>
                  {points.length === 0 ? (
                    <EmptyState>No overlapping days yet.</EmptyState>
                  ) : (
                    <ScatterPlot title={`${p.x.label} vs ${p.y.label}`} points={points} xLabel={p.x.label} yLabel={p.y.label} xUnit={p.x.unit} yUnit={p.y.unit} />
                  )}
                </Card>
              );
            })}
          </div>
          <Note>{data.note}</Note>
        </>
      )}
    </div>
  );
}
