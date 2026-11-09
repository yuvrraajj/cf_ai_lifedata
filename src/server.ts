import { createWorkersAI } from "workers-ai-provider";
import { routeAgentRequest } from "agents";
import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { convertToModelMessages, pruneMessages, stepCountIs, streamText } from "ai";
import { authorizeAgentRoute, type AuthEnv } from "./auth";
import { handleApi } from "./api/router";
import { withDedupedStream } from "./ai/dedupe";
import { createTools, systemPrompt } from "./ai/tools";
import { OWNER_USER_ID } from "./shared";
import { startScheduledSyncs } from "./sync/schedule";
import { processDeadLetter, processIngestMessage } from "./queues/ingest";
import type { IngestMessage } from "./queues/types";
import { reconcilePendingBatches } from "./queues/reconcile";

export { SyncWorkflow } from "./sync/workflow";

// Free-tier friendly and function-calling capable (Workers AI model page, verified 2026-11-09).
export const CHAT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

type AppEnv = Env & AuthEnv;

export class ChatAgent extends AIChatAgent<Env> {
  maxPersistedMessages = 100;
  chatRecovery = true;

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions) {
    // The wrapper fixes tokens being streamed twice; see src/ai/dedupe.ts.
    const workersai = createWorkersAI({ binding: withDedupedStream(this.env.AI) });

    const now = Date.now();
    const result = streamText({
      model: workersai(CHAT_MODEL, { sessionAffinity: this.sessionAffinity }),
      system: systemPrompt(now),
      // Read-only tools; the user id is fixed here on the server, never chosen by the model.
      tools: createTools({ db: this.env.DB, userId: OWNER_USER_ID, now: () => now }),
      messages: pruneMessages({
        messages: await convertToModelMessages(this.messages),
        toolCalls: "before-last-2-messages",
        reasoning: "before-last-message"
      }),
      stopWhen: stepCountIs(5),
      abortSignal: options?.abortSignal
    });

    return result.toUIMessageStreamResponse();
  }
}

export default {
  async fetch(request: Request, env: AppEnv) {
    const api = await handleApi(request, env);
    if (api) return api;

    const guard = (req: Request, route: { name: string }) =>
      authorizeAgentRoute(req, route, env);

    return (
      (await routeAgentRequest(request, env, {
        onBeforeConnect: guard,
        onBeforeRequest: guard
      })) || new Response("Not found", { status: 404 })
    );
  },

  // Cron Trigger: start one sync Workflow per connected source. Logs ids and counts only.
  async scheduled(controller: ScheduledController, env: AppEnv) {
    const r = await startScheduledSyncs(env.DB, env.SYNC, controller.scheduledTime);
    const queued = await reconcilePendingBatches(env.DB, env.INGEST_QUEUE, controller.scheduledTime);
    console.log(JSON.stringify({
      event: "scheduled_sync",
      started: r.started.length,
      duplicates: r.duplicates.length,
      failed: r.failed.length,
      batchesExamined: queued.examined,
      batchesRequeued: queued.enqueued,
      batchRequeueFailures: queued.failed,
    }));
  },

  async queue(batch, env: AppEnv) {
    for (const message of batch.messages) {
      if (batch.queue === "lifedata-ingest-dlq") await processDeadLetter(message, env.DB);
      else await processIngestMessage(message, { db: env.DB, archive: env.RAW_BUCKET, now: Date.now });
    }
  }
} satisfies ExportedHandler<AppEnv, IngestMessage>;
