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

**Status:** code complete, 215 tests passing (typecheck, lint and build clean). **Not yet run against a real Spotify account or deployed**; the migration is applied locally only. Verified: sync runner on real D1 (idempotent re-sync, cursor saved only after commit, resume after a failed page, lease exclusion, retry/Retry-After, `reauth_required`, `failing` after 3 runs), token encryption and refresh, OAuth start/callback/disconnect, scheduler, sync API, chat tools with a scripted model. **Not verified without a live run:** the `SyncWorkflow` class itself (it is a thin wrapper and cannot run under Node tests), Spotify's real response shapes, `played_at` start-vs-end semantics, history horizon, Workflow CPU limits.

**Setup to go live (the owner does these; never paste secrets into chat):**
1. Spotify dashboard: create an app (owner needs Premium for Development Mode), register redirect URIs `https://lifedata-api.yuvraj-bais29.workers.dev/v1/connect/spotify/callback` and, for local, `http://127.0.0.1:5199/v1/connect/spotify/callback`.
2. Secrets: `npx wrangler secret put SPOTIFY_CLIENT_ID`, `SPOTIFY_REDIRECT_URI`, `TOKEN_ENC_KEY` (value from `openssl rand -base64 32`; losing it makes stored tokens unreadable, you would reconnect). Local: the same names in `.dev.vars`.
3. `npm run db:migrate:remote` (applies `0002_tokens.sql`), then `npm run deploy`.
4. `POST /v1/connect/spotify/start` with the bearer token, open the returned `url` in a browser, approve. Then `POST /v1/sync/spotify` or wait for the 30-minute cron; check `GET /v1/sync`.

**Tasks**
- Spotify OAuth (authorization code with PKCE or server flow), scope `user-read-recently-played`; tokens encrypted (AES-GCM, versioned key) in D1.
- Spotify connector: incremental sync using `after` cursor; dedupe on `played_at + track id`.
- Cron Trigger starts a Workflow per run; steps: lease, fetch, normalize, upsert, advance cursor; full-jitter backoff; failure counter and `reauth_required`.
- `sync_state` table, `GET /v1/sync`.
- Minimal chat on the starter shell: `summarize_range`, `get_events`, `sync_status` tools; system prompt forbidding unsourced numbers; conversation persisted in the Agent's DO SQLite.
- Tests: backoff, cursor-advance-after-commit, tool-call assertions with a stubbed model.

**Acceptance criteria**
- A scheduled run ingests real plays, a second run adds zero duplicates, and killing a run mid-way resumes from the stored cursor.
- Expired token => refresh; failed refresh => `reauth_required`, no retry storm.
- Asking "how many tracks did I play last week?" calls `summarize_range` and the answer's numbers all appear in the tool result.
- **All four assignment requirements demonstrably met in the deployed app.**

**Spotify note:** the current developer policy conflicts with this use (see [RISKS.md](RISKS.md) R1). The owner chose to build it; the mock connector remains the CI path and fallback. Spotify's recent-played history is limited to the 50 most recent items per call; a `before`/`after` smoke test against your account determines the real history horizon (UNVERIFIED).

**Learn:** (a) Durable workflows versus cron, OAuth token lifecycle, and the agent/tool boundary. (b) *Question:* how do you run multi-step work that survives failures, and keep an LLM from inventing facts? (c) *On paper first:* sequence diagram of sync with a failure after upsert but before cursor save, and one for a chat turn showing which component computes each number. (d) *Interview:* 1) Why a Workflow for sync rather than doing it inside the cron handler? 2) How do you store and refresh OAuth tokens safely, and what happens when refresh fails? 3) How do you stop an LLM from fabricating numbers, and how do you test non-deterministic output?

---

## ===== CUT LINE: stop here and the assignment is complete =====

---

## Layer 3: push connector, Queue, R2, backfill, DLQ (~12-15 h)

**Tasks**
- Apple Health bridge: first prove one HealthKit sample type can be POSTed from a Shortcut (UNVERIFIED), else a minimal bridge app.
- Ingest path: archive raw to R2 -> `ingest_batches` row -> enqueue -> consumer -> normalize -> upsert -> mark processed. Per-message ack.
- DLQ consumer and a replay endpoint; reconciler for `received` batches older than N minutes.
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
