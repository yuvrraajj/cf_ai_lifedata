import { listSyncStates } from "../db/sync-state.js";
import { listConnectedSources } from "../db/tokens.js";
import { isSyncableSource } from "../sync/factory.js";
import type { SyncWorkflowBinding } from "../sync/schedule.js";
import { apiError, json } from "./http.js";

export interface SyncApiEnv {
  DB: D1Database;
  SYNC?: SyncWorkflowBinding;
}

/** GET /v1/sync: connection and last-run state for each source. Machine-readable codes only. */
export async function handleSyncStatus(env: SyncApiEnv, userId: string, now: number): Promise<Response> {
  const [connected, states] = await Promise.all([listConnectedSources(env.DB, userId), listSyncStates(env.DB, userId)]);
  const byId = new Map(states.map((s) => [s.source, s]));
  return json(200, {
    now,
    sources: connected.filter(isSyncableSource).map((source) => {
      const s = byId.get(source);
      return {
        source,
        status: s?.status ?? "idle",
        lastSuccessAt: s?.lastSuccessAt ?? null,
        lastError: s?.lastError ?? null,
        lastErrorAt: s?.lastErrorAt ?? null,
        consecutiveFailures: s?.consecutiveFailures ?? 0,
        running: s?.leaseUntil != null && s.leaseUntil > now,
      };
    }),
  });
}

/** POST /v1/sync/:source: starts a Workflow instance and returns at once (202). */
export async function handleSyncNow(env: SyncApiEnv, userId: string, source: string): Promise<Response> {
  if (!isSyncableSource(source)) return apiError(404, "unknown_source");
  if (!env.SYNC) return apiError(503, "not_configured", { missing: ["SYNC"] });
  if (!(await listConnectedSources(env.DB, userId)).includes(source)) return apiError(409, "not_connected");
  try {
    const instance = await env.SYNC.create({ id: `${source}-manual-${crypto.randomUUID()}`, params: { source } });
    return json(202, { started: true, instanceId: instance.id });
  } catch {
    return apiError(502, "workflow_unavailable");
  }
}
