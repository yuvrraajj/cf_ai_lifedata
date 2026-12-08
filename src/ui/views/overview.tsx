import { useApi, type Overview } from "../api";
import { Sparkline } from "../charts/charts";
import { Card, EmptyState, ErrorState, Loading, Note } from "../components";
import { formatValue } from "../format";
import { METRIC_COLORS } from "../palette";

const TODAY_LABEL: Record<string, string> = { sleep_analysis: "Last night", body_mass: "Latest today" };

export function OverviewView({ onOpenMetric }: { onOpenMetric: (id: string) => void }) {
  const { data, error, loading, reload } = useApi<Overview>("/v1/dashboard/overview");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorState error={error ?? "no_data"} onRetry={reload} />;

  const music = data.music.today;
  const sent = data.health.filter((m) => m.lastSampleAt !== null);
  return (
    <div className="space-y-4">
      {sent.length === 0 && <EmptyState>No Health data yet. Send a batch from your Shortcut to see it here.</EmptyState>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {sent.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => onOpenMetric(m.id)}
            className="rounded-xl border border-kumo-line bg-kumo-base p-4 text-left transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-kumo-ring"
          >
            <div className="text-xs text-kumo-inactive">{m.label}</div>
            <div className="mt-1 text-2xl font-semibold text-kumo-default">{formatValue(m.today, m.unit)}</div>
            <div className="text-xs text-kumo-inactive">
              {TODAY_LABEL[m.id] ?? "Today"} · 7-day avg {formatValue(m.average, m.unit)}
            </div>
            <div className="mt-2">
              <Sparkline label={`${m.label}, last 7 days`} values={m.days.map((d) => d.value)} color={METRIC_COLORS[m.id]} />
            </div>
          </button>
        ))}
      </div>

      <Card title="Music today">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-2xl font-semibold text-kumo-default">{music?.plays ?? 0} plays</div>
            <div className="text-xs text-kumo-inactive">{formatValue(music?.estimatedHours ?? 0, "h")} estimated</div>
          </div>
          <Sparkline label="Listening hours, last 7 days" values={data.music.days.map((d) => d.estimatedHours)} color={METRIC_COLORS.music} />
        </div>
      </Card>

      <Note>
        Days are in India time. {data.note} {data.music.note}
      </Note>
    </div>
  );
}
