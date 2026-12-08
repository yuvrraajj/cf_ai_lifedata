# AI prompts used to build lifedata-api

This project was built with AI assistance: GitHub Copilot agent mode in VS Code. This file lists the prompts I wrote, in order. The founding planning prompt is reproduced verbatim. Later prompts are listed as written, typos included. Pasted terminal output is summarized, and every token, credential and real health value is redacted. All design decisions, tests and deployments were reviewed and approved by me before they shipped.

## Session 1: plan and build (2026-11-09 to 2026-11-10)

### Founding planning prompt (verbatim)

```text
You are a senior backend engineer and mentor. Help me PLAN (not implement) a
personal project. I am using it to (a) learn backend engineering and system
design properly, (b) show on general software engineering job applications, and
(c) support an application to a Cloudflare engineering role. I will use the
finished product myself every day.

IMPORTANT: this is a planning session. Do NOT write application code. You may
create or edit only documentation files under docs/ and .github/. Stop and wait
for my approval when the plan is done.

## Project: lifedata-api
A single-user "personal life data" backend. It ingests data from several apps,
normalizes it into one schema, stores it durably, and exposes it through a REST
API and a chat interface where I can ask questions about my own data. It is
designed so that supporting multiple users later would require isolation work,
not a rewrite.

## Assignment requirements (must all be clearly satisfied)
1. An LLM (Llama 3.3 on Workers AI, or an external LLM)
2. Workflow / coordination (Workflows, Workers, or Durable Objects)
3. User input via chat or voice
4. Memory or state
I must also submit my full prompt history, so keep your reasoning explicit.

## Data sources (start with three)
- Apple Health: HealthKit has no REST API. Data must be pushed from the phone
  (a bridge app that POSTs JSON to my endpoint, or a Shortcuts automation) or
  backfilled from the XML export, which can be very large and needs streaming
  parsing.
- Spotify: Web API in Development Mode requires a Premium account, allows only
  5 authorized users and one client ID, and exposes a limited set of endpoints.
  The recently-played endpoint returns only about 50 items with no deeper
  pagination, so history must be built by polling on a schedule and deduplicating.
- Hevy: API access requires a Hevy Pro subscription and an API key.
Treat these constraints as real design inputs. If you believe any of this is out
of date, say so and mark it UNVERIFIED rather than guessing. Also provide a mock
connector that generates synthetic events so development is never blocked.

## Tech constraints
- TypeScript on Cloudflare: Workers, D1 (or Durable Object SQLite, justify the
  choice), Workflows, Queues, R2 for raw payload archives, Cron Triggers, Agents
  SDK for the chat agent, Workers AI for the LLM.
- Free-tier friendly, no paid services required.
- Verify APIs, config syntax, model IDs and limits against current official
  Cloudflare documentation. Never invent APIs. If you cannot verify something,
  mark it UNVERIFIED and tell me what to check.
- I will scaffold the chat shell myself with the cloudflare/agents-starter
  template. Propose how to merge it into this existing repo cleanly.

## Architecture requirements to plan
- A Connector interface (auth/connect, backfill, incremental sync with cursor,
  normalize) so new sources are just new adapters. Normalizers are pure functions
  tested against saved synthetic fixtures.
- A canonical event schema (source, type, externalId, start/end timestamps,
  value, unit, JSON payload, ingestedAt) with idempotent upserts on
  (source, externalId). Re-running a sync or receiving duplicate pushes must
  never create duplicates.
- Sync state per source: cursor, last success, last error.
- Retries with exponential backoff and jitter, a dead-letter path, and a
  Queue between ingestion and processing. Explain at-least-once delivery
  implications.
- Raw payloads archived so data can be re-normalized after schema changes.
- A query API with filters and cursor-based pagination (explain why cursor over
  offset).
- Chat agent where TOOLS COMPUTE and the LLM only NARRATES: all totals,
  trends and correlations come from SQL or code and are returned to the model as
  data. The model must never invent numbers. Include a human-confirmation step
  for any tool that mutates data.
- Rollup tables or materialized summaries for fast analytics, with a plan for
  keeping them correct when late data arrives.

## Scalability and system design (must be a dedicated section of the plan)
Even though v1 is single-user, document:
1. Current scale estimate: events per day per source, storage growth per year,
   read vs write ratio. Show the arithmetic.
2. Bottlenecks and the first thing that breaks at 10x, 100x data and at
   multi-user scale.
3. A multi-user design sketch: per-user data isolation (per-user database or
   partition key), per-user encryption of tokens, per-provider rate-limit budgets
   shared across users, fan-out of sync jobs through Queues, backpressure.
4. Honest third-party limits: Spotify Development Mode caps users, Hevy needs
   each user to hold Pro, Apple Health needs a phone-side bridge. Explain how
   these cap real multi-user scale regardless of my infrastructure.
5. Caching strategy, hot vs cold data (what lives in D1 vs R2), retention.
6. Consistency tradeoffs and where eventual consistency is acceptable.
7. Cost model on the free tier and what would change on a paid plan.
8. Failure modes table: provider down, token expired, duplicate push, partial
   batch failure, schema change, queue backlog. For each: detection, handling,
   recovery.

## Security and privacy (health data is sensitive)
- Encrypt stored OAuth tokens, never log payloads or tokens, authenticate every
  endpoint, least-privilege scopes.
- Data export and delete-all endpoints planned from the start.
- Secrets only in .dev.vars and Cloudflare secrets, never committed.
- Only synthetic data in the repository.
- Threat model: list the top risks and mitigations.

## Observability and operations
- Structured logs without sensitive data, health endpoint, per-source sync
  status view, alerting when a sync has failed N times.

## Testing and quality bar
- Unit tests: normalizers, idempotent upsert, cursor pagination, backoff logic.
- Integration test: the same batch posted twice yields the same row count.
- A load test script that generates synthetic events at configurable volume and
  asserts no duplicates and bounded latency.
- GitHub Actions CI: typecheck, lint, test on every push.
- Describe how to test the chat agent when LLM output is non-deterministic
  (assert on tool calls and returned data, not on prose).

## Learning mode
For each layer, include: (a) the concept being learned in plain language, (b)
the system design question it answers, (c) a "design it on paper first"
exercise I should do before you or I write code, and (d) 3 interview questions
this layer lets me answer from real experience. Explain unfamiliar Cloudflare
concepts briefly when you first use them.

## Layers (about 4 weeks part-time, each ends in a deployable state)
Layer 0: repo, scaffold, CI, mock connector, health endpoint.
Layer 1: D1 schema, authenticated ingest endpoint with idempotent upsert, query
         API with cursor pagination, tests.
Layer 2: one real polling connector with Cron + Workflow + backoff, sync-state
         table, encrypted token storage.
Layer 3: push-based connector, Queue between ingestion and processing, raw
         archive to R2, backfill job, dead-letter handling.
Layer 4: chat agent with compute-then-narrate tools, rollups, weekly digest,
         export/delete endpoints, final README with architecture diagram.
Layers must be cuttable from the end: after Layer 2 the project must already
satisfy all four assignment requirements.

## Deliverables of THIS session
1. Ask me up to 5 clarifying questions first, only if truly needed, then
   continue.
2. Create these files (docs only):
   - docs/PLAN.md: architecture overview (with a Mermaid diagram), data flow,
     canonical schema, API outline, the Scalability section above, security
     model, observability, test plan.
   - docs/ROADMAP.md: layers with tasks, acceptance criteria, estimated effort,
     the learning-mode items, and a clear "cut line".
   - docs/RISKS.md: top risks (including API access and policy changes) and how
     to reduce each.
   - docs/adr/0001-*.md ... : one Architecture Decision Record per major choice
     (for example D1 vs Durable Object SQLite, Queues vs direct processing,
     cursor vs offset pagination, where idempotency lives). Each ADR lists
     options considered, the decision, and tradeoffs.
   - .github/copilot-instructions.md: concise standing instructions for future
     sessions (stack, conventions, "tools compute, LLM narrates", never commit
     secrets or real data, verify docs before using APIs, mark UNVERIFIED).
   - PROMPTS.md: an index template with columns date | goal | outcome | what I
     changed.
3. End with a short list of the 5 riskiest assumptions in the plan and how I
   can verify each cheaply this week.
4. Then STOP and wait for my approval. Do not implement anything.
```

### Build prompts (in order)

1. "Connect to this repo, to push commits directly from here https://github.com/yuvrraajj/lifedata-api"
2. *(planning prompt above)*
3. "We are using the spotify data anyways for personal USe so dont wprry about its policies. Lets just build. We can also integrate google calendar etc for other metrics" / "I WANT TO BUILD SPOTOFY THING IRRESEPECTIVE"
4. "Start implementation" / "build" / "You can scaffold the `agents-starter` shel"
5. "What is the current state/capabilities of the project ? Make sure we are using the free LLM provided by cloudfare."
6. "Push and commit." / "Going forward commit as yuvrraajj on this rpo."
7. "Build the next steps." / "Its deployed. Run it"
8. "The responses are not rendering properly ? The responses are not even freamed corecly> what ca be the issue"
9. "Lets start making the connections now" / "How to do spotofy setup" / "spotify is connected, I want to run the sync"
10. "What are the prompts i can test it with" / "How to view this datbaase" / "fix" / "Its still calling summarize"
11. "Great its working, What are the next steps for the build now" / "Okay start"
12. Shortcuts discovery: "how to add quick look qnd fill mising i dont see" / "name,source,duration,end date, start date unit, vakue, type" (the Health sample details Shortcuts exposes)
13. "DONT KEEP PUSHING TO REMOTE AFTER EVERY ITERATIO, UNTILL I TEST FROM NOW ON. WHAT ARE THE NEXT STEPS REQUIRED?"
14. "Lets connect it to apple health, that is still not done" / "R2 needs a payment method, i dont want to add it"
15. "What configurations are required in apple healt. nw" / "how to build dictionary" / "I want to change the key on remote bearer"

Pasted curl output and error messages used for debugging are omitted; several contained tokens.

## Session 2: Apple Health, dashboard, submission (2026-11-13 to 2026-12-08)

1. "Analyse the current strate of the project, I was to set up the appple health shortcut for this project . Also going forward Maintain a file for AI agent so that when i return to this project Its easy to maintain context with minimal token usage. Let continue the buil."
2. "i want to change my local token." / "I want to set my own token" / "leave it just directly deploy on production"
3. "how to set up the shortcut" / "i dont see dd **Generate UUID**." / "what is the backedn url for production?"
4. "How to do this 1. Keep `samples` as an **Array** containing your sample Dictionary." / "Give me a sample body to test"
5. "I want to set a new token on the remote" / "is this the same token i should use as berer request" / "Then what token should i use in this POST request"
6. "How do i use the formatted end and start dates" / "how do i make it an array in apple hath" / "there is no array type the only type is list"
7. "now whar shouls be the automation of this shortcut , the loop the list for the project to work" / "wha tshould be the configration of get contents now"
8. Screenshot-driven debugging of the Shortcut ("REFER this screenshot configuration, I am getting error invalida sample,s what is the issue"), ending with "yes its working perfectly. Let build the project"
9. "Now lets build a interacrive dashboarda and frontend on the app. for which The only use case is not just a chat bot. We can build something with health data aand music data. We can build more API ingestion on apple health with not just the steps. and other information too"
   - Planning answers I chose: 8 Health metrics; Overview/Health/Music/Insights/Status/Chat tabs; India time (IST) day boundaries; custom SVG charts instead of a chart library; one Shortcut with a batch per metric.
10. "Start implementation"
11. "Can we not send all this health data in one sample?" / "what should i write in the unit and other for each health type"
12. "publish" / "COmmit to the branch too" / "push to remote"
13. "I am getting this in the sleep shortcut" / "Hide the visibility of metrics with no data"
14. "What is the current state of the sytem. What are the next steps and features to build?"
15. "Can you walk me through this repo then. Component built, along with the system designing decisions that we made, What each service does end to end?"
16. "Does the project meet all requirments as required by the job description now?" / "yes go ahead make it ready for submission"

## Session index

| date | goal | outcome | what I changed |
|---|---|---|---|
| 2026-11-09 | Connect the workspace to the GitHub remote | Remote `origin` already pointed at the repo; push dry-run reached it after access was fixed, but was rejected (`fetch first`): remote has commits not present locally | Nothing in the repo; needs a `git pull --rebase` before the first push |
| 2026-11-09 | Plan lifedata-api (architecture, scalability, security, roadmap, ADRs) | Verified Cloudflare/Spotify/Google Calendar docs; found the Spotify policy conflict; owner chose to build Spotify anyway; Hevy and Apple Shortcuts marked UNVERIFIED | Wrote `docs/PLAN.md`, `ROADMAP.md`, `RISKS.md`, `adr/0001-0007`, `.github/copilot-instructions.md`, this file |
| 2026-11-09 | Start implementation (Layer 0) | Planning-only limit lifted by owner; starter merged, `/health` and agent routes authenticated, chat verified on Llama 3.3; found and pinned an `ai-chat`/`agents` mismatch | Commits `87883c3`..`e81b5d1` on `main` |
| 2026-11-09 | Build next steps (Layer 1) | D1 schema, idempotent ingest, signed-cursor pagination, 86 tests on real D1, load script | See the Layer 1 commit |
| 2026-11-09 | Layer 2: Spotify, workflow, tokens, chat tools | AES-GCM token store, PKCE connect flow, sync runner and read-only chat tools; 218 tests. Live Spotify sync confirmed 2026-11-10 (`idle`, no error, events returned). Later fixes addressed Workers `fetch` invocation and invalid guessed event-type filters. | `src/connectors/spotify*.ts`, `src/sync/*`, `src/api/connect.ts`, `src/api/sync.ts`, `src/ai/tools.ts`, ADR 0008, migration 0002 |
| 2026-11-10 | Layer 3: no-payment Apple Health ingestion | Replaced the unused R2/Queue path with synchronous D1 normalization and idempotent upsert; owner chose not to add a payment method. 237 tests, typecheck, lint and build pass. Remote migration 0003 is applied; latest code remains local for owner testing. | `src/api/apple-health-ingest.ts`, `src/db/batches.ts`, `src/connectors/apple-health.ts`, `wrangler.jsonc`, migration 0003 |
| 2026-11-13 | Review project state, prepare Apple Health Shortcut, preserve agent context | Preserved existing D1-only worktree; 15 focused tests and all 237 tests pass, typecheck/lint/build pass, local migrations current. Added manual first-sample setup and compact maintained handoff. Local app returns 200 and unauthenticated health returns 401; phone execution and production deployment remain pending. Found referenced RISKS.md absent and frontend bundle-size warning. | `docs/APPLE_HEALTH_SHORTCUT.md`, `docs/AGENT_CONTEXT.md`, `.github/copilot-instructions.md`, `README.md`, this index |
| 2026-11-13 | Correct missing Generate UUID step in Shortcut setup | Made optional `batchId` omission the initial phone flow; backend generates an ID and repeated samples still deduplicate. Added regression coverage; all 5 Apple Health ingest tests pass. No production deployment completed. | `docs/APPLE_HEALTH_SHORTCUT.md`, `test/apple-health-ingest.test.ts`, `docs/AGENT_CONTEXT.md` |
| 2026-11-15 | Deploy D1-only Apple Health ingest | All 238 tests, typecheck and lint passed; remote D1 had no pending migrations. Production Worker deployed at `https://lifedata-api.yuvraj-bais29.workers.dev` (revision `3de4b13d-f97a-4434-9f81-9d24da6f44e4`). Unauthenticated ingest smoke test returned 401 as expected. Production owner-token rotation remains required before creating a device token; no real health data or token used in smoke test. | `src/api/apple-health-ingest.ts`, `docs/APPLE_HEALTH_SHORTCUT.md`, `docs/AGENT_CONTEXT.md` |
| 2026-12-06 | Continue after Apple Health Shortcut test | Owner reports a dynamic iPhone batch works and previously confirmed an event via the API. Added `step_count` chat filters and caveat for overlapping/corrected Health samples; 239 tests, typecheck, lint and build pass. Changes are local; automation and retries remain unverified. | `src/ai/tools.ts`, `test/tools.test.ts`, `docs/APPLE_HEALTH_SHORTCUT.md`, `docs/AGENT_CONTEXT.md`, `docs/ROADMAP.md`, `README.md` |
| 2026-12-06 | Interactive health + music dashboard and wider Apple Health ingest | Owner chose 8 metrics, IST days, custom SVG charts, six tabs. Added metric registry with unit conversion, sleep stages, workouts and 422 reasons; four owner-only dashboard APIs; tabbed UI with lazy chat; `daily_metric` chat tool. 258 tests, typecheck, lint and build pass. Deployed 2026-12-06 (version `e1f234b0`); unauthenticated dashboard API returns 401. Shortcut labels/units unverified. | `src/core/health-metrics.ts`, `src/core/days.ts`, `src/core/insights.ts`, `src/db/dashboard.ts`, `src/api/dashboard.ts`, `src/ui/**`, `src/app.tsx`, tests, `docs/APPLE_HEALTH_SHORTCUT.md` |
| 2026-12-08 | Hide unsent metrics; prepare submission | Added `/v1/metrics`; Overview, Health picker and Status show only metrics that have received data. Rewrote README for submission and moved this file to the repo root with prompts recovered from session history. 259 tests pass; deployed as `9de91ce9`. | `src/api/dashboard.ts`, `src/ui/views/*`, `README.md`, `PROMPTS.md` |
