import { useApi, type Overview } from "../api";
import { Card, ErrorState, Loading, Note } from "../components";
import { relativeTime } from "../format";

export function StatusView() {
  const { data, error, loading, reload } = useApi<Overview>("/v1/dashboard/overview");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorState error={error ?? "no_data"} onRetry={reload} />;

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="Connected sources" action={<button type="button" className="text-xs text-kumo-inactive hover:text-kumo-default" onClick={reload}>Refresh</button>}>
        {data.sources.length === 0 ? (
          <Note>No polled sources connected.</Note>
        ) : (
          <ul className="space-y-2 text-sm">
            {data.sources.map((s) => (
              <li key={s.source} className="flex items-center justify-between gap-2">
                <span className="capitalize text-kumo-default">{s.source}</span>
                <span className={s.status === "idle" && !s.lastError ? "text-kumo-success" : "text-kumo-danger"}>
                  {s.status}
                  {s.lastError ? ` · ${s.lastError}` : ""} · synced {relativeTime(s.lastSuccessAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Apple Health">
        <div className="mb-3 text-sm text-kumo-default">Last upload {relativeTime(data.appleHealth.lastUploadAt)}</div>
        <ul className="space-y-1 text-sm">
          {data.health
            .filter((m) => m.lastSampleAt !== null)
            .map((m) => (
              <li key={m.id} className="flex justify-between gap-2">
                <span className="text-kumo-default">{m.label}</span>
                <span className="text-kumo-default">latest sample {relativeTime(m.lastSampleAt)}</span>
              </li>
            ))}
        </ul>
        {data.health.some((m) => m.lastSampleAt === null) && (
          <div className="mt-3">
            <Note>Not sent yet: {data.health.filter((m) => m.lastSampleAt === null).map((m) => m.label).join(", ")}.</Note>
          </div>
        )}
      </Card>
    </div>
  );
}
