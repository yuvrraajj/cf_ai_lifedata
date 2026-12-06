import { useState } from "react";
import { useApi, type MusicSummary } from "../api";
import { BarChart } from "../charts/charts";
import { Card, EmptyState, ErrorState, Loading, Note, RangePicker, rangeQuery, type RangeDays } from "../components";
import { formatValue } from "../format";
import { METRIC_COLORS } from "../palette";

function Ranked({ rows }: { rows: { key: string; label: string; detail?: string | null; plays: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.plays));
  if (rows.length === 0) return <EmptyState>No plays in this range.</EmptyState>;
  return (
    <ol className="space-y-2">
      {rows.map((r, i) => (
        <li key={r.key} className="text-sm">
          <div className="flex justify-between gap-2">
            <span className="truncate text-kumo-default">
              <span className="mr-2 text-kumo-inactive">{i + 1}</span>
              {r.label}
              {r.detail && <span className="text-kumo-inactive"> · {r.detail}</span>}
            </span>
            <span className="shrink-0 text-kumo-inactive">{r.plays}</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-kumo-elevated">
            <div className="h-1.5 rounded-full" style={{ width: `${(r.plays / max) * 100}%`, background: METRIC_COLORS.music }} />
          </div>
        </li>
      ))}
    </ol>
  );
}

export function MusicView() {
  const [days, setDays] = useState<RangeDays>(30);
  const { data, error, loading, reload } = useApi<MusicSummary>(`/v1/music/summary?${rangeQuery(days)}`);

  return (
    <div className="space-y-4">
      <Card title="Listening" action={<RangePicker value={days} onChange={setDays} />}>
        {loading && !data ? (
          <Loading />
        ) : error || !data ? (
          <ErrorState error={error ?? "no_data"} onRetry={reload} />
        ) : (
          <>
            <div className="mb-3 flex gap-6">
              <div>
                <div className="text-2xl font-semibold text-kumo-default">{data.totals.plays}</div>
                <div className="text-xs text-kumo-inactive">plays</div>
              </div>
              <div>
                <div className="text-2xl font-semibold text-kumo-default">{formatValue(data.totals.estimatedHours, "h")}</div>
                <div className="text-xs text-kumo-inactive">estimated</div>
              </div>
            </div>
            <BarChart title="Estimated listening hours per day" labels={data.days.map((d) => d.date)} values={data.days.map((d) => (d.plays > 0 ? d.estimatedHours : null))} unit="h" color={METRIC_COLORS.music} />
            <div className="mt-3">
              <Note>{data.note}</Note>
            </div>
          </>
        )}
      </Card>
      {data && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card title="Top artists">
            <Ranked rows={data.topArtists.map((a) => ({ key: a.artist, label: a.artist, plays: a.plays }))} />
          </Card>
          <Card title="Top tracks">
            <Ranked rows={data.topTracks.map((t) => ({ key: t.trackId, label: t.trackName ?? "Unknown track", detail: t.artist, plays: t.plays }))} />
          </Card>
        </div>
      )}
    </div>
  );
}
