import { createWorkersAI } from "workers-ai-provider";
import { routeAgentRequest } from "agents";
import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { convertToModelMessages, pruneMessages, stepCountIs, streamText } from "ai";
import { authorizeAgentRoute, type AuthEnv } from "./auth";
import { handleApi } from "./api/router";
import { withDedupedStream } from "./ai/dedupe";
import { startScheduledSyncs } from "./sync/schedule";

export { SyncWorkflow } from "./sync/workflow";

// Free-tier friendly and function-calling capable (Workers AI model page, verified 2026-11-09).
export const CHAT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

const SYSTEM_PROMPT = `You are the assistant for a personal life-data app.
You currently have no tools and no access to the user's data. Do not state, estimate or invent any personal figures, counts, dates or trends. If asked about their data, say it is not connected yet.
When tools are added later, every number you state must come from a tool result; never calculate numbers yourself.`;

type AppEnv = Env & AuthEnv;

export class ChatAgent extends AIChatAgent<Env> {
  maxPersistedMessages = 100;
  chatRecovery = true;

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions) {
    // The wrapper fixes tokens being streamed twice; see src/ai/dedupe.ts.
    const workersai = createWorkersAI({ binding: withDedupedStream(this.env.AI) });

    const result = streamText({
      model: workersai(CHAT_MODEL, { sessionAffinity: this.sessionAffinity }),
      system: SYSTEM_PROMPT,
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
    console.log(JSON.stringify({ event: "scheduled_sync", started: r.started.length, duplicates: r.duplicates.length, failed: r.failed.length }));
  }
} satisfies ExportedHandler<AppEnv>;
