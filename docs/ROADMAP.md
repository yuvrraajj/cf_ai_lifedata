# Roadmap

About 4 weeks part-time (~12-15 h/week). Each layer ends in a deployable state. Effort estimates are for one person and include the paper exercise, tests and docs. Plan details live in [PLAN.md](PLAN.md).

## Cut line

**After Layer 2 all four assignment requirements are met** (LLM, workflow, chat input, memory/state). Layers 3 and 4 are cuttable from the end. Note: a minimal chat (read-only compute-then-narrate tools) is built in Layer 2 even though richer chat lands in Layer 4.

```
L0 -- L1 -- L2 ====[ CUT LINE: assignment complete ]==== L3 -- L4 -- (Calendar stretch)
```

## Working agreement per layer

1. Do the "design it on paper first" exercise and keep it as a photo or note under `docs/prompt-history/`.
2. Write tests with the code. 3. Deploy at the end. 4. Add a row to [PROMPTS.md](PROMPTS.md).

---

## Layer 0: repo, scaffold, CI, mock connector, health (~6-8 h)

**Tasks**
- Merge `cloudflare/agents-starter` into the repo root. **Done 2026-11-09** (see merge notes).
- TypeScript strict config, ESLint, Vitest; GitHub Actions running typecheck, lint, test.
- Canonical event types, `Connector` interface, deterministic mock connector, pure normalizer with fixtures.
- Authenticated `/health`; `.dev.vars.example`; `.gitignore` for secrets.

**Acceptance criteria**
- CI green on push. `/health` rejects missing/invalid credentials and returns 200 with a valid one.
- Mock connector output is identical for the same seed; no real data or secrets in the repo.
- Deployed Worker answers `/health`.

**Merge notes (as done):** the template was cloned to a temp directory and merged by hand. Kept: UI shell (`src/app.tsx`, `client.tsx`, `styles.css`, `index.html`, `vite.config.ts`), the starter's runtime dependencies, and its MIT notice (`LICENSE.agents-starter`). Replaced: `package.json` (merged with this repo's scripts and dev tooling), `tsconfig.json` (extends `agents/tsconfig`), `wrangler.jsonc` (Worker `lifedata-api`; `/health` and `/agents/*` run Worker-first), `src/server.ts`. Removed: the demo weather/calculator/scheduling tools, the MCP panel (an authenticated user could attach arbitrary tool servers), oxlint/oxfmt, and the starter's CI workflows. Changed: the model is `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (the starter's `kimi-k2.7-code` needs a paid billing method); `/agents/*` is authenticated and only the agent named `owner` is reachable. Run `npm run types` after changing `wrangler.jsonc`. `npm approve-scripts` was used for `esbuild`, `workerd` and `fsevents` only (npm 11 skips install scripts otherwise).

**Verified at runtime (2026-11-09, `npm run dev` after `wrangler login`):** `/health` returns 401 without or with a wrong token and 200 with the owner token; agent routes return 401 for a missing or wrong token and 403 for any agent name except `owner`, over both HTTP and WebSocket; an authorized WebSocket connects and a chat turn streams a reply from Llama 3.3 that says it has no data access. The UI itself was not opened in a browser.

**Dependency pin:** `@cloudflare/ai-chat` is pinned to exactly `0.9.3`. Version `0.9.4` (what `^0.9.3` resolves to) calls `host._withAgentSpan`, which `agents@0.17.4` does not define, so every agent request returned a 500 even though the declared peer range allows it. Upgrade `agents` and `ai-chat` together, and re-run the smoke checks.

**Workers AI duplicate-token shim:** Workers AI streams every token twice per chunk (OpenAI-style `choices[0].delta.content` and a native top-level `response`), and `workers-ai-provider` 3.2.1, 3.3.1 and 4.0.1 all emit both, so chat text rendered doubled ("II currently currently have no have no"). Version 4.x is not an option yet because it needs `ai@^7` while `agents` and `ai-chat` require `^6`. `src/ai/dedupe.ts` wraps the AI binding and removes the native copy only when the OpenAI-style copy carries the same data. `test/ai-dedupe.test.ts` has a canary test that fails once the provider is fixed upstream; at that point delete the shim and its use in `src/server.ts`. Re-check this when changing the model, since another model may stream in a different format.

**Learn:** (a) Serverless edge compute and bindings: code runs in short-lived isolates and reaches storage through declared bindings. (b) *Question:* where does state live when no server stays up? (c) *On paper first:* draw request flow Worker -> bindings (D1, R2, Queue, AI, DO) and mark which are stateful, which are stateless. (d) *Interview questions:* 1) What are the tradeoffs of Workers versus a long-running server (cold start, CPU limit, no local disk)? 2) Why code against a Connector interface with a mock instead of the real API? 3) What belongs in CI for a deployable service and why does it run on every push?

---

## Layer 1: D1 schema, ingest, query API (~8-10 h) — implemented 2026-11-09

**Status:** done and verified: 86 tests on real D1 (workerd), plus a live load run (5,000 events, full replay changed 0 rows, 0 duplicates; local emulator p95 ingest 85 ms, page 12 ms; production latency not measured). Ingest uses the owner token until per-device tokens arrive in Layer 3; REST routes accept the token only in the `Authorization` header.

**First-time setup:** `npm run db:migrate:local`, then `npm run dev`. For deploy: `npx wrangler d1 create lifedata`, paste the returned `database_id` into `wrangler.jsonc`, `npm run db:migrate:remote`, `npx wrangler secret put API_TOKEN`. (Creating the remote database is not done yet.) Load test: `API_TOKEN=... npm run load`.

**Tasks**
- Migrations for `events`, `sync_state`, `ingest_batches`; repository layer requiring `user_id`.
- `POST /v1/ingest/:source` with auth, size cap, schema validation, idempotent batch upsert via `db.batch()`.
- `GET /v1/events` with filters and signed cursor pagination.
- Unit and integration tests; load-script skeleton.

**Acceptance criteria**
- Posting the same batch twice yields the same row count. Updating a changed event updates, not duplicates.
- Paginating 10,000 events with tied timestamps returns each exactly once; inserting during traversal does not duplicate or skip.
- Cross-user query returns nothing (tested with a second synthetic user).

**Learn:** (a) Idempotency and keyset (cursor) pagination. (b) *Question:* how do you make a write safe to repeat, and a list stable while data changes? (c) *On paper first:* write the schema and primary key; draw a timeline of two duplicate deliveries and one late event; write the cursor's contents and the exact `WHERE` clause. (d) *Interview:* 1) Why a composite natural key plus `ON CONFLICT` instead of check-then-insert? 2) Why cursor over offset pagination, and what makes a cursor stable? 3) How do indexes change rows-read cost on D1, and what does an index cost on writes?

---

## Layer 2: first real connector, workflow, tokens, minimal chat (~14-18 h) — implemented 2026-11-09

**Status:** code complete; 218 tests pass (typecheck and lint clean; production build passed before the latest chat-tool filter change). Live Spotify OAuth and sync were confirmed on 2026-11-10: `/v1/sync` returned `idle`, `lastError: null`, and `/v1/events?source=spotify` returned real plays. This verifies the deployed Workflow, token refresh/load path and Spotify response parsing. The latest chat type-filter validation change is committed locally; verify that deployment separately. Automated real-D1 tests cover idempotent re-sync, cursor save after commit, resume after a failed page, lease exclusion, retry/Retry-After, `reauth_required`, and `failing` after 3 runs; token encryption/refresh, OAuth, scheduler, sync API and chat tool calls are also tested. Still unverified: `played_at` start-vs-end semantics, history available before the first sync, and behavior if more than 50 plays occur between syncs.

**Live setup completed:** the owner configured Spotify OAuth and encrypted token secrets, applied the remote migration and deployed. OAuth connected and a manual sync returned recent plays. Local dev uses `.dev.vars`; never commit or paste secrets.

**Delivered**
- Spotify OAuth with PKCE and a single-use callback state; versioned AES-GCM token storage in D1.
- Spotify incremental sync with stable event ids; a live run confirmed real plays are ingested.
- Workflow, 30-minute cron, lease, retries, failure status, and authenticated manual sync/status endpoints.
- Read-only chat tools whose values are computed in SQL/code; conversation state remains in the Agent Durable Object.
- 218 tests, including scripted tool-call and real-D1 sync tests.

**Acceptance criteria**
- A manual live run ingests real plays. Idempotent re-sync and page-failure resume are covered by real-D1 tests; a second live sync and cron firing remain useful operational checks.
- Expired token => refresh; failed refresh => `reauth_required`, no retry storm.
- Asking "how many tracks did I play last week?" calls `summarize_range` and the answer's numbers all appear in the tool result.
- **All four assignment requirements demonstrably met in the deployed app.**

**Spotify note:** the current developer policy conflicts with this use (see [RISKS.md](RISKS.md) R1). The owner chose to build it; the mock connector remains the CI path and fallback. Spotify's recent-played history is limited to the 50 most recent items per call; a `before`/`after` smoke test against your account determines the real history horizon (UNVERIFIED).

**Learn:** (a) Durable workflows versus cron, OAuth token lifecycle, and the agent/tool boundary. (b) *Question:* how do you run multi-step work that survives failures, and keep an LLM from inventing facts? (c) *On paper first:* sequence diagram of sync with a failure after upsert but before cursor save, and one for a chat turn showing which component computes each number. (d) *Interview:* 1) Why a Workflow for sync rather than doing it inside the cron handler? 2) How do you store and refresh OAuth tokens safely, and what happens when refresh fails? 3) How do you stop an LLM from fabricating numbers, and how do you test non-deterministic output?

---

## ===== CUT LINE: stop here and the assignment is complete =====

---

## Layer 3: push connector, Queue, R2, backfill, DLQ (~12-15 h)

**Status:** implementation in progress; the first async Apple Health path is implemented. It archives raw samples to private R2, stores a `received` batch row, queues a reference-only message, normalizes and upserts in the consumer, tracks DLQ status, and re-enqueues stale batches from cron. Owner-only source-scoped ingest-token management and the normalizer are included. The owner reports Shortcuts exposes Name, Source, Duration, End Date, Start Date, Unit, Value, and Type; ISO 8601 date formatting is available. The listed fields contain no sample identifier, so identical samples may collide under the deterministic fallback ID. Verified with synthetic D1/R2/Queue tests, full suite (240 tests), typecheck, lint and build. Migration 0003 is local only. **Not deployed or tested against a real Shortcut.** Do not put the owner API token in a Shortcut.

**Tasks**
- Apply migration 0003 remotely; create the named R2 bucket and Queues, then deploy. Configure an R2 lifecycle expiry for raw health batches before sending real data.
- Issue a device token through `POST /v1/ingest-tokens`; keep it in the Shortcut only. `GET /v1/ingest-tokens` lists metadata; `DELETE /v1/ingest-tokens/:id` revokes it.
- Build the Shortcut Dictionary with `startDate` and `endDate` formatted as ISO 8601; test one sample end to end and verify it becomes an event.
- Add a replay endpoint for DLQ batches; streaming XML export backfill remains pending.

**Production resource setup (not run):**
```sh
npx wrangler d1 migrations apply lifedata --remote
npx wrangler r2 bucket create lifedata-raw
npx wrangler r2 bucket lifecycle add lifedata-raw apple-health-raw-expiry owner/apple_health --expire-days 90
npx wrangler queues create lifedata-ingest
npx wrangler queues create lifedata-ingest-dlq
npm run deploy
```
- Streaming XML export backfill in bounded chunks.

**Acceptance criteria**
- Duplicate `batch_id` is a no-op; redelivered queue message does not change row counts.
- A poisoned message lands in the DLQ with its batch id; fixing the normalizer and replaying from R2 recovers it.
- A multi-hundred-MB synthetic XML streams without exceeding Worker memory.
- Re-normalizing archived payloads after a `schema_ver` bump produces updated rows without duplicates.

**Learn:** (a) Decoupling with queues, at-least-once delivery, dead letters, raw-versus-normalized storage. (b) *Question:* what happens when processing fails halfway, or the same message arrives twice? (c) *On paper first:* a table of every failure point (after R2 write, after enqueue, mid-batch, after ack) with the expected state and the recovery action. (d) *Interview:* 1) What does at-least-once delivery force you to do in the consumer? 2) Why archive raw payloads, and when would you replay them? 3) How do you apply backpressure when a queue backs up?

---

## Layer 4: full chat, rollups, digest, export/delete, README (~14-18 h)

**Tasks**
- Rollup tables, dirty-bucket recompute Workflow, `computed_at` freshness.
- Tool catalog: `compare_ranges`, `correlate`, `get_rollups`; approval-gated mutating tools (server re-authorizes).
- Weekly digest Workflow (Cron weekly) generated from SQL numbers, narrated by the model.
- Hevy connector if API access is verified (UNVERIFIED; otherwise mock stays the third source).
- `POST /v1/export`, `DELETE /v1/data` with per-store completion report.
- Load test script at configurable volume; final README with architecture diagram.

**Acceptance criteria**
- Late and duplicate events never change a rollup beyond the correct recompute; rollup totals equal `SUM` over `events` in a reconciliation test.
- Load test of 100k synthetic events: zero duplicates, p95 ingest latency within the stated budget (set after the Layer 1 baseline).
- Delete-all leaves zero rows/objects for the user in D1, R2, DO storage and queues, and reports each.
- A mutating tool call without approval is rejected server-side.

**Learn:** (a) Pre-aggregation, eventual consistency, data lifecycle. (b) *Question:* how do you keep summaries correct under late data, and how do you really delete everything? (c) *On paper first:* a late-event timeline across two days showing dirty marks and recomputes; an inventory of every place user data lives. (d) *Interview:* 1) Recompute versus incrementally update a rollup: tradeoffs? 2) Where is eventual consistency acceptable in this system and where not? 3) How would you design deletion across several stores and prove it completed?

---

## Stretch: Google Calendar (~6-8 h, extends the 4 weeks)

Read-only `calendar.events.readonly`; page-token backfill; `nextSyncToken` incremental sync; on `410 GONE` clear state and full-sync. Store minimal fields (start, end, duration, calendar id, event id) and keep titles/attendees out of D1 and out of model prompts by default. Verify OAuth consent/testing-mode limits and the announced quota billing changes first.

## Weekly checks (cheap assumption tests)

See the riskiest-assumption list in [RISKS.md](RISKS.md).
