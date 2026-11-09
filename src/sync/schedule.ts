import { listConnectedSources } from "../db/tokens.js";
import { OWNER_USER_ID } from "../shared.js";
import { isSyncableSource, type SyncParams } from "./factory.js";

/** The slice of the Workflow binding this code uses, so tests can fake it. */
export interface SyncWorkflowBinding {
  create(options: { id: string; params: SyncParams }): Promise<{ id: string }>;
}

export interface ScheduleResult {
  started: string[];
  /** Instance ids that already existed (a repeated trigger for the same slot); not an error. */
  duplicates: string[];
  failed: string[];
}

/**
 * Starts one Workflow instance per connected source. The id is derived from the schedule slot, so a
 * cron that fires twice for the same time cannot start two runs; the sync lease covers the rest.
 */
export async function startScheduledSyncs(
  db: D1Database,
  workflow: SyncWorkflowBinding,
  scheduledTime: number,
): Promise<ScheduleResult> {
  const result: ScheduleResult = { started: [], duplicates: [], failed: [] };
  const sources = (await listConnectedSources(db, OWNER_USER_ID)).filter(isSyncableSource);
  for (const source of sources) {
    const id = `${source}-${scheduledTime}`;
    try {
      await workflow.create({ id, params: { source } });
      result.started.push(id);
    } catch (e) {
      // Workflows throws when the id is already in use; anything else is recorded by id only (no error text).
      if (e instanceof Error && /already|exist|in use/i.test(e.message)) result.duplicates.push(id);
      else result.failed.push(id);
    }
  }
  return result;
}
