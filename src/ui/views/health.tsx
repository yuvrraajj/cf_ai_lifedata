import { useState } from "react";
import { useApi, type DailyMetric, type MetricList } from "../api";
import { BarChart, LineChart, StackedBarChart } from "../charts/charts";
import { Card, EmptyState, ErrorState, Loading, Note, RangePicker, rangeQuery, Segmented, type RangeDays } from "../components";
import { METRIC_COLORS, SLEEP_STAGE_STYLES } from "../palette";

const METRICS = [
  ["step_count", "Steps"],
  ["active_energy", "Energy"],
  ["walking_running_distance", "Distance"],
  ["heart_rate", "Heart rate"],
  ["resting_heart_rate", "Resting HR"],
  ["sleep_analysis", "Sleep"],
  ["workout", "Workouts"],
  ["body_mass", "Weight"],
] as const;
const LABEL = new Map<string, string>(METRICS);

function MetricChart({ data }: { data: DailyMetric }) {
  const { metric, days } = data;
  const labels = days.map((d) => d.date);
  const color = METRIC_COLORS[metric.id];
  const title = `${metric.label} per day`;
  switch (metric.aggregation) {
    case "sleep":
      return (
        <StackedBarChart
          title={title}
          labels={labels}
          unit="min"
          series={SLEEP_STAGE_STYLES.map((s) => ({ ...s, values: days.map((d) => d.stages?.[s.key] ?? 0) }))}
        />
      );
    case "stats":
      return <LineChart title={title} labels={labels} values={days.map((d) => d.value)} range={days.map((d) => ({ min: d.min, max: d.max }))} unit={metric.unit} color={color} />;
    case "latest":
      return <LineChart title={title} labels={labels} values={days.map((d) => d.value)} unit={metric.unit} color={color} />;
    default:
      return <BarChart title={title} labels={labels} values={days.map((d) => d.value)} unit={metric.unit} color={color} />;
  }
}

export function HealthView({ metric, onMetric }: { metric: string; onMetric: (id: string) => void }) {
  const list = useApi<MetricList>("/v1/metrics");
  if (list.loading && !list.data) return <Loading />;
  if (list.error || !list.data) return <ErrorState error={list.error ?? "no_data"} onRetry={list.reload} />;

  const available = METRICS.map(([id]) => id).filter((id) => list.data!.metrics.some((m) => m.id === id && m.lastSampleAt !== null));
  if (available.length === 0) return <EmptyState>No Health data yet. Send a batch from your Shortcut to see charts here.</EmptyState>;
  const selected = available.includes(metric as (typeof available)[number]) ? metric : available[0]!;

  return (
    <div className="space-y-4">
      <Segmented label="Health metric" options={available} value={selected} onChange={onMetric} format={(id) => LABEL.get(id) ?? id} />
      <MetricPanel key={selected} metric={selected} />
    </div>
  );
}

function MetricPanel({ metric }: { metric: string }) {
  const [days, setDays] = useState<RangeDays>(30);
  const { data, error, loading, reload } = useApi<DailyMetric>(`/v1/metrics/daily?metric=${encodeURIComponent(metric)}&${rangeQuery(days)}`);
  const withData = data?.days.filter((d) => d.value !== null || d.count > 0).length ?? 0;

  return (
    <Card title={LABEL.get(metric)} action={<RangePicker value={days} onChange={setDays} />}>
      {loading && !data ? (
        <Loading />
      ) : error || !data ? (
        <ErrorState error={error ?? "no_data"} onRetry={reload} />
      ) : withData === 0 ? (
        <EmptyState>No {data.metric.label.toLowerCase()} data in this range. Try a longer range.</EmptyState>
      ) : (
        <>
          <MetricChart data={data} />
          <div className="mt-3">
            <Note>
              {withData} of {data.days.length} days have data. {data.metric.aggregation === "sleep" ? "Sleep counts on the day it ends. " : ""}
              {data.note}
            </Note>
          </div>
        </>
      )}
    </Card>
  );
}
