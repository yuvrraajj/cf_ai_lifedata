import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { buildSyncDeps, isSyncableSource, type SyncParams } from "./factory.js";
import { failureCode, finishRun, MAX_PAGES_PER_RUN, startRun, syncOnePage, type RunTotals } from "./run.js";

const ERROR_PREFIX = "sync_error:";

const codeFromMessage = (message: string): string => new RegExp(`${ERROR_PREFIX}([a-z_]{1,40})`).exec(message)?.[1] ?? "unknown";

/** Messages carry only a short code, never provider text; permanent errors skip the Workflow's retries. */
function stepError(e: unknown): Error {
  const { code, retryable } = failureCode(e);
  const message = `${ERROR_PREFIX}${code}`;
  return retryable ? new Error(message) : new NonRetryableError(message);
}

/**
 * Thin durable wrapper: all behavior lives in run.ts, which is tested on real D1.
 * Each page is its own step, so a restart resumes at the page it stopped on and never redoes committed pages.
 */
export class SyncWorkflow extends WorkflowEntrypoint<Env, SyncParams> {
  async run(event: WorkflowEvent<SyncParams>, step: WorkflowStep) {
    const source = event.payload.source;
    if (!isSyncableSource(source)) throw new NonRetryableError(`${ERROR_PREFIX}unknown_source`);

    const started = await step.do("acquire-lease", async () => {
      try {
        return await startRun(buildSyncDeps(this.env, source));
      } catch (e) {
        throw stepError(e);
      }
    });
    if (!started) return { skippedLease: true } as const;

    const totals: RunTotals = { pages: 0, received: 0, changed: 0, skipped: 0 };
    try {
      for (let i = 0; i < MAX_PAGES_PER_RUN; i++) {
        const page = await step.do(
          `page-${i}`,
          { retries: { limit: 2, delay: "30 seconds", backoff: "exponential" }, timeout: "2 minutes" },
          async () => {
            try {
              return await syncOnePage(buildSyncDeps(this.env, source));
            } catch (e) {
              throw stepError(e);
            }
          },
        );
        totals.pages++;
        totals.received += page.received;
        totals.changed += page.changed;
        totals.skipped += page.skipped;
        if (page.done) break;
      }
    } catch (e) {
      const code = codeFromMessage(e instanceof Error ? e.message : "");
      await step.do("record-failure", async () => finishRun(buildSyncDeps(this.env, source), { ok: false, code }));
      throw new NonRetryableError(`${ERROR_PREFIX}${code}`);
    }
    await step.do("record-success", async () => finishRun(buildSyncDeps(this.env, source), { ok: true }));
    return { skippedLease: false, ...totals } as const;
  }
}
