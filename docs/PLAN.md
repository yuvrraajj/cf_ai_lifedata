# lifedata-api: Architecture Plan

Single-user personal life-data backend on Cloudflare. It ingests Apple Health, Spotify and Hevy (Google Calendar later), normalizes everything into one canonical event schema, stores it durably, and exposes a REST API plus a chat agent over the data. Multi-user support later is isolation work, not a rewrite.

Facts marked **UNVERIFIED** could not be confirmed against official docs on 2026-11-09 and must be checked before relying on them. Cloudflare limits and prices below were read from the official pages listed in [Verification references](#verification-references) on that date; re-check before deploying.

## Assignment mapping

| Requirement | Where it is satisfied | Layer |
|---|---|---|
| LLM | Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (24k context, function calling) | 2 |
| Workflow / coordination | Cron Trigger starts a Workflow per source sync; Agents SDK Durable Object coordinates chat | 2 |
| User input | Chat UI over WebSocket (agents-starter shell) | 2 |
| Memory / state | Agent Durable Object SQLite (conversation) plus D1 (life data, sync state) | 2 |

A minimal chat (read-only tools) ships in Layer 2 so the project is complete if cut after Layer 2.

## Architecture

```mermaid
flowchart LR
  subgraph Sources
    SP[Spotify Web API]
    HV[Hevy API]
    AH[Phone bridge / Shortcut<br/>Apple Health]
    GC[Google Calendar<br/>stretch]
    MK[Mock connector]
  end
  CRON[Cron Trigger] --> WF[Sync Workflow<br/>per source run]
  SP --> WF
  HV --> WF
  GC --> WF
  MK --> WF
  AH -->|POST /v1/ingest| API[Worker API<br/>auth + validate]
  WF --> NORM[Normalize<br/>pure functions]
  API --> R2[(R2 raw archive)]
  API --> Q[[Queue]]
  Q --> CONS[Queue consumer]
  CONS --> NORM
  Q -.max retries.-> DLQ[[Dead-letter queue]]
  WF --> R2
  NORM --> UPS[Idempotent upsert]
  UPS --> D1[(D1: events, sync_state,<br/>rollups, batches)]
  D1 --> ROLL[Rollup Workflow<br/>dirty buckets]
  ROLL --> D1
  D1 --> QAPI[GET /v1/events<br/>cursor pagination]
  D1 --> TOOLS[Typed tools<br/>SQL computes]
  TOOLS --> AGENT[Chat Agent DO<br/>LLM narrates]
  AGENT --> UI[Chat UI]
  QAPI --> UI
```

Layers 0-2 have no Queue or R2: Workflows call the connector, normalize, and upsert directly. Layer 3 adds the Queue/R2 path for pushed data and backfill.

## Data flow

1. **Polled sources (Spotify, Hevy, Calendar):** Cron fires, creates a Workflow instance keyed by `source + scheduled time`. Steps: load cursor, fetch page(s), normalize, upsert batch, then persist cursor. The cursor is advanced only after the events it covers are committed.
2. **Pushed source (Apple Health):** phone POSTs JSON to `/v1/ingest/apple_health` with a device token. The Worker validates and size-caps the body, writes the raw payload to R2, records a batch row in D1 (`status=received`), and enqueues one message per batch (not per event). The consumer normalizes and upserts, then marks the batch `processed`.
3. **Backfill:** XML export is streamed and parsed in bounded chunks on a client or Worker, each chunk posted as an ingest batch. The whole export is never held in Worker memory (128 MB limit).
4. **Reads:** REST and chat tools read only D1.

## Connector interface

```ts
interface Connector<Raw = unknown> {
  readonly source: SourceId;
  connect?(ctx: ConnectContext): Promise<ConnectResult>;
  backfill(ctx: SyncContext, cursor: Cursor | null): Promise<Page<Raw>>;
  incrementalSync(ctx: SyncContext, cursor: Cursor | null): Promise<Page<Raw>>;
  normalize(raw: Raw): CanonicalEvent[]; // pure, no I/O, no clock
}
```

`normalize` is a pure function tested against saved synthetic fixtures. The mock connector implements the same interface with seeded, deterministic output including pagination, duplicates, and injectable failures, so development never waits on a provider.

## Canonical schema (D1)

```sql
CREATE TABLE events (
  user_id      TEXT NOT NULL,
  source       TEXT NOT NULL,            -- spotify | hevy | apple_health | gcal | mock
  type         TEXT NOT NULL,            -- e.g. track_play, workout, sleep, steps
  external_id  TEXT NOT NULL,            -- stable id from the source
  start_at     INTEGER NOT NULL,         -- epoch ms UTC
  end_at       INTEGER,                  -- epoch ms UTC, null for instants
  value        REAL,                     -- primary numeric value
  unit         TEXT,
  payload      TEXT NOT NULL,            -- JSON, validated at ingress
  schema_ver   INTEGER NOT NULL,
  ingested_at  INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, source, external_id)
) WITHOUT ROWID;
CREATE INDEX events_time ON events (user_id, start_at, source, external_id);
CREATE INDEX events_type_time ON events (user_id, type, start_at);

CREATE TABLE sync_state (
  user_id TEXT NOT NULL, source TEXT NOT NULL,
  cursor TEXT, last_success_at INTEGER, last_error TEXT, last_error_at INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,                  -- idle | running | reauth_required | failing
  lease_until INTEGER,
  PRIMARY KEY (user_id, source)
);

CREATE TABLE ingest_batches (
  user_id TEXT NOT NULL, batch_id TEXT NOT NULL, source TEXT NOT NULL,
  status TEXT NOT NULL,                  -- received | processed | dead (Layer 1 writes only processed)
  received_count INTEGER NOT NULL, changed_count INTEGER NOT NULL,
  r2_key TEXT, sha256 TEXT,              -- sha256 of the canonical events; r2_key from Layer 3
  received_at INTEGER NOT NULL, processed_at INTEGER, error_code TEXT,
  PRIMARY KEY (user_id, batch_id)
);

CREATE TABLE rollups_daily (
  user_id TEXT NOT NULL, day TEXT NOT NULL, source TEXT NOT NULL,
  type TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day, source, type, metric)
);
CREATE TABLE rollup_dirty (
  user_id TEXT NOT NULL, day TEXT NOT NULL, marked_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
```

Idempotency lives in the primary key (see ADR 0004): `INSERT ... ON CONFLICT (user_id, source, external_id) DO UPDATE SET ... WHERE excluded.payload <> events.payload OR ...`. Re-running a sync or receiving a duplicate push changes nothing. `external_id` must be stable and source-defined: Spotify `played_at + track id`, Hevy workout id, Apple Health UUID if available. The owner reports Shortcuts exposes Name, Source, Duration, End Date, Start Date, Unit, Value, and Type, but no identifier in that detail list; the current normalizer therefore uses a deterministic composite of type, dates, value, unit, and source. Identical samples can collide, and corrected samples can appear as new events; verify actual serialization and availability of an identifier on-device.

## API outline

All routes require authentication, including `/health`. Owner routes use the owner bearer token. `POST /v1/ingest/:source` instead requires a source-scoped device bearer token; owner credentials are not accepted for ingestion. One deliberate exception is `GET /v1/connect/spotify/callback`: a browser redirect cannot carry a header, so it is authenticated by a single-use, 10-minute `state` issued to an authenticated `/start` call (ADR 0008); it never echoes request values and saves nothing without a valid state.

| Route | Purpose |
|---|---|
| `GET /health` | liveness plus migration version; no data |
| `POST /v1/ingest/apple_health` | requires an active Apple Health device token and `{batchId?, samples:[{name,source,duration,startDate,endDate,unit,value,type}]}`; archives the raw batch to private R2, records `received` in D1, sends only its reference to Queue, and returns `202`. Max 500 samples and 1 MiB. A repeated `batchId` with matching content is idempotent; different content returns `409` |
| `POST /v1/ingest/:source` (other sources) | requires an active device token scoped to `:source`; validates canonical events and writes synchronously with `200 {batchId, received, changed, duplicate}` (max 500 events, 1 MiB, strict schema, atomic) |
| `POST /v1/ingest-tokens` | owner-authenticated; creates an Apple Health device token and returns its plaintext once |
| `GET /v1/ingest-tokens` | owner-authenticated; lists token metadata only, never the token or hash |
| `DELETE /v1/ingest-tokens/:id` | owner-authenticated; revokes the token |
| `GET /v1/events` | filters: `from` (inclusive), `to` (exclusive), `source`, `type`, `limit` (max 200), `cursor`; epoch-ms integers; unknown parameters are rejected |
| `GET /v1/sync` | per-source status for connected sources: status, last success, last error code, consecutive failures, `running` |
| `POST /v1/sync/:source` | starts a sync Workflow instance and returns `202 {started, instanceId}`; the lease prevents overlap with the cron run |
| `GET /v1/connect` | per source: configured, connected, sync status; no secrets |
| `POST /v1/connect/spotify/start` | creates PKCE verifier and single-use state, returns the Spotify authorize URL (`503 not_configured` names missing settings, never values) |
| `GET /v1/connect/spotify/callback` | state-authenticated (see above); exchanges the code, stores encrypted tokens, clears `reauth_required` |
| `DELETE /v1/connect/spotify[?purge=true]` | deletes tokens and sync state; `purge=true` also deletes that user's Spotify events |
| `GET /v1/rollups` | daily aggregates with `computed_at` |
| `POST /v1/export`, `GET /v1/export/:id` | async export job, short-lived private download |
| `DELETE /v1/data` | delete-all job (requires confirmation token) |
| `/agents/...` | chat agent WebSocket via `routeAgentRequest` |

**Cursor pagination:** the cursor is an opaque, signed encoding of `(start_at, source, external_id, as_of_ingested_at, filter_hash)`. Queries seek with `WHERE (start_at, source, external_id) > (?, ?, ?)` on the `events_time` index and `ingested_at <= as_of`. Offset pagination re-scans skipped rows (cost grows with page depth) and shifts or duplicates rows when inserts or late data arrive mid-traversal (ADR 0003).

## Retries, backoff, DLQ, at-least-once

- **Backoff:** full-jitter exponential, `delay = random(0, min(cap, base * 2^attempt))`, honouring `Retry-After` on 429/503. Permanent errors (401 after refresh failure, 400/422 schema errors) are not retried; they set `status=reauth_required` or send the batch to the DLQ.
- **Workflow steps:** use per-step retry configuration (Workflows documents `retries.limit/delay/backoff`). A native jitter option is not documented, so jitter is applied in code where it matters. Exact config syntax: verify when implementing.
- **Queue:** Apple Health messages carry only owner/source/batch/R2 identifiers, not health values. `max_retries` is 3 with a DLQ consumer that marks the batch `dead`; individual messages are acked or retried with `msg.retry({ delaySeconds: 30 })`. A scheduled reconciler re-enqueues up to 50 `received` batches older than 5 minutes, covering the non-atomic R2/D1/Queue boundary.
- **At-least-once:** Queues documents at-least-once delivery, so a message may be delivered more than once. Consumers must be idempotent: the unique key makes upserts safe, and `ingest_batches.status` makes batch processing safe to repeat. Ack per message so a failure on message 8 does not replay 1-7 (a thrown error retries the whole batch).
- **No cross-service atomicity:** R2 write, Queue send, and D1 write are separate. Order is R2 archive, D1 batch row, enqueue; a scheduled reconciler re-enqueues stale `received` batches.

## Chat agent: tools compute, the LLM narrates

- Tools are typed and read-only. Implemented in Layer 2: `summarize_range` (count, sum, hours, distinct tracks by source/type), `top_artists`, `latest_events` (max 25), `sync_status`. Planned: `compare_ranges`, `correlate(metric_a, metric_b, window)`. Each runs SQL or code and returns structured JSON that echoes the UTC range it used; unit conversions (seconds to hours) are done in code so the model never converts. Tools take no user id: it is fixed server-side.
- The system prompt forbids stating numbers not present in tool output. The model never does arithmetic that matters; ratios, trends and correlations are computed in code.
- Mutating tools (Layer 4: delete range, re-run backfill, delete-all) set `needsApproval` in the Agents SDK tool definition. The approval is only UI-level, so the server re-authorizes and re-validates on execution; a client that skips the UI cannot mutate.
- Calendar event text and track names are untrusted input: tools return minimal fields, and tool output is data, not instructions (prompt-injection mitigation).
- Conversation history lives in the Agent Durable Object's SQLite; life data stays in D1 (ADR 0007).

## Rollups and late data

Events stay the source of truth. Ingest marks the old and new day of any inserted or changed event in `rollup_dirty`. A scheduled Workflow recomputes each dirty day from `events` (replace, not increment) and clears the mark only if no newer mark arrived. Recompute-from-source is idempotent, so late events, corrected timestamps, and duplicate deliveries cannot double count. Rollups carry `computed_at` so chat can report freshness.

## Scalability and system design

### 1. Current scale estimate (assumptions, to be replaced by measurements)

| Source | Events/day | Basis |
|---|---|---|
| Apple Health | 500 | step/heart-rate samples aggregated to ~hourly plus workouts and sleep |
| Spotify | 40 | ~40 plays/day |
| Hevy | 12 | a workout is one event plus ~10 set events on gym days, averaged |
| **Total** | **552** | |

- Per year: 552 x 365 = **201,480 events**.
- Row size ~1 KiB including indexes: 201,480 KiB = **~197 MiB/year**; +20% for rollups/sync/batch tables = **~236 MiB/year**. D1 Free caps a database at 500 MB, so ~2 years of headroom. Account total on Free is 5 GB.
- Raw archive at 1-3 KiB/event: 0.2-0.6 GB/year in R2 (Free: 10 GB-month).
- Writes: 552 events x 3 rows (table + 2 secondary indexes; D1 counts index writes) = **1,656 rows written/day** vs Free limit 100,000/day (1.7%).
- Reads: ~50 API/chat queries/day x ~100 rows each = **5,000 rows read/day** vs 5,000,000/day (0.1%), assuming indexed queries; a missing index turns a query into a table scan (201,480 rows read per scan), so index discipline is the real read budget.
- Read:write ratio: ~3:1 by rows (5,000:1,656) but ~1:5 by request count when ingest is batched, since writes arrive in a few batches while reads are individual. Workload is write-bursty, read-light.
- Workflows: Spotify every 30 min = 48 runs/day x ~4 steps = 192 steps/day vs Free 3,000/day. Queue: 1 message per ingest batch, not per event, so ~20 batches x 3 ops = 60 ops/day vs 10,000/day.
- Workers AI: Llama 3.3 70B costs 26,668 neurons/M input tokens and 204,805 neurons/M output tokens. A turn with 3,000 input and 400 output tokens = 80 + 82 = **~162 neurons**; the free 10,000 neurons/day allows ~61 such model calls/day, ~30 chat turns if each turn uses a tool call plus a narration call. Chat is the first free-tier ceiling you can hit.
- Spotify polling: `recently-played` returns at most 50 items per call, so poll every 30 min is safe only while plays < 50 per 30 min; use 15 min if heavy listening.

### 2. Bottlenecks: what breaks first

| Scale | First thing to break | Why / arithmetic |
|---|---|---|
| 1x | Chat free neurons | ~30 turns/day cap |
| 10x (5,520 events/day) | D1 Free 500 MB database | ~5.4 MiB/day => full in ~92 days; writes 16,560 rows/day still under 100k |
| 100x (55,200/day) | D1 Free daily write limit | 165,600 rows/day > 100,000; on Paid, 10 GB/database cap in ~190 days at ~54 MiB/day, and one-DB single-threaded write bursts (1 ms/query => max ~1,000 q/s; use `batch()` to amortize) |
| Multi-user | Isolation and provider limits, not compute | tenant leakage risk, Spotify 5-user cap, per-provider rate budgets |

### 3. Multi-user design sketch

- **Isolation:** every table is keyed by `user_id` and all queries go through one repository layer that requires a server-derived `user_id` (never client-supplied). Step 1: single D1 with `user_id` keys. Step 2: per-user D1 (D1 is documented as designed for per-user/per-tenant databases; Paid includes 100,000 databases, $0.10/month each beyond) selected by a tenant router. Per-database binding at that count needs verification (UNVERIFIED: how many databases can be bound or addressed dynamically; docs mention ~5,000 bindings per script, so dynamic access via the REST API or a different pattern would be required).
- **Token encryption:** per-user data key (DEK) wraps provider tokens with AES-GCM; DEKs wrapped by a key-encryption key held as a Cloudflare secret; key version stored alongside ciphertext for rotation.
- **Provider budgets:** a per-provider token bucket (Durable Object) shared by all users; sync jobs call `acquire(provider)` before each request.
- **Fan-out:** a scheduler enqueues one `sync(user, source)` message per due pair; consumers run with bounded `max_concurrency`; 429s call `retry({ delaySeconds })` to create backpressure; a per-user lease prevents duplicate runs.
- **Backpressure:** queue depth and oldest-message age drive alerts; free-plan retention is 24 h so a backlog older than that loses messages.

### 4. Honest third-party ceilings

- **Spotify Development Mode:** owner must have Premium; max 5 authorized users; quota modes restrict further. Extended quota is, per Spotify's docs, only for organizations meeting criteria including 250k MAU (verified 2026-11-09). So Spotify caps real multi-user scale at 5 people no matter the infrastructure.
- **Hevy:** per the brief needs each user to hold Pro and an API key (**UNVERIFIED**: official API docs were not retrievable on 2026-11-09).
- **Apple Health:** no server API; each user needs a phone-side bridge or Shortcut, and Shortcuts' access to HealthKit sample types is **UNVERIFIED**.
- **Google Calendar:** read-only scope `calendar.events.readonly` is accepted by `events.list`; public apps using sensitive scopes need Google verification; quota 10,000 req/min/project and 600 req/min/user/project, with billing changes announced for later in 2026 (verify).

### 5. Caching, hot vs cold, retention

- **Hot (D1):** recent normalized events (~12-24 months), sync state, rollups, batch ledger.
- **Cold (R2):** raw payload archives and older monthly event snapshots (compacted, verified, then removed from D1); long-range rollups remain in D1.
- **Raw retention:** keep long enough to re-normalize after a schema change (default 90 days, configurable), then expire via lifecycle rule. Delete-all purges everything.
- **Caching:** only safe derived summaries, keyed by user + range + `computed_at`, short TTL. Never cache raw private events in shared caches.

### 6. Consistency tradeoffs

- Strong: a committed event row is authoritative; idempotent upsert is serializable within D1.
- Eventual (acceptable): ingest returns `202` before normalization; rollups lag by one recompute cycle; sync status is best-effort; export/delete are async jobs with visible state.
- Not acceptable: serving rollups without `computed_at`, or double-counting a re-delivered event.

### 7. Cost model

Free tier (Workers Free: 100k requests/day, 10 ms CPU/request, 50 subrequests/invocation; D1 5M rows read, 100k rows written/day; Queues 10k ops/day, 24 h retention; Workflows 3,000 steps/day, 1 GB-month state; R2 10 GB-month, 1M Class A, 10M Class B ops; Workers AI 10,000 neurons/day) covers v1 at estimated load. Caveats: 10 ms CPU per Worker request is tight for JSON parsing and crypto (UNVERIFIED how much CPU AES-GCM plus a 500-event batch needs; measure); Cron Triggers max 5 per account on Free. Workflow step/storage billing began 2026-08-10 per the pricing page. On Workers Paid ($5/month minimum): 10M requests, 30M CPU-ms, 25B D1 rows read, 50M rows written included; Workers AI beyond 10,000 neurons/day at $0.011/1,000 neurons (the Llama 3.3 model is also published at $0.293/M input and $2.253/M output tokens); Queues 1M ops/month included then $0.40/M. Paid also lifts the D1 database cap to 10 GB, subrequests to 10,000, retention to 4-14 days, and CPU limits.

### 8. Failure modes

| Failure | Detection | Handling | Recovery |
|---|---|---|---|
| Provider down / 429 | HTTP 5xx/429, `consecutive_failures` rises | bounded exponential backoff with jitter, honour `Retry-After`; cursor not advanced | next run resumes from cursor; alert after N consecutive failures |
| Token expired / revoked | 401 on call or refresh failure | one refresh attempt; else `status=reauth_required`, stop retrying | user re-connects; sync resumes from stored cursor |
| Duplicate push | same `batch_id` or same `(user, source, external_id)` | ledger returns existing result; upsert is a no-op | none needed; row count unchanged |
| Partial batch failure | per-event validation error or D1 error mid-batch | commit valid events, record failed items, ack per message, retry only failures | failed items to DLQ with batch id; replay after fix |
| Schema change at source | normalizer validation failures spike | quarantine raw payload in R2, mark batch `dead`, do not drop | fix normalizer, bump `schema_ver`, replay from R2 |
| Queue backlog | queue depth / oldest-message-age metrics | raise consumer concurrency, shed non-critical work, delay low-priority sources | drain before 24 h Free retention expires; reconciler re-enqueues `received` batches |

## Security model

- Every endpoint authenticated. Ingest uses a source-scoped per-device bearer token (SHA-256 hash only in D1, shown once, revocable); owner API/chat credentials cannot ingest. Owner credentials use constant-time digest comparison; device credentials are matched by their full SHA-256 hash. Rotate/revoke on suspicion.
- **Known limitation (Layer 0):** browsers cannot set headers on a WebSocket upgrade, so the chat UI sends the owner token as a `token` query parameter. URLs can appear in logs and proxies; treat the token as exposed to those, rotate it if logs are shared, and replace it with a short-lived signed ticket or cookie before any multi-user use. REST clients use the `Authorization` header.
- OAuth tokens encrypted at rest (AES-GCM, versioned key); least-privilege scopes: Spotify `user-read-recently-played`, Calendar `calendar.events.readonly`.
- Never log payloads, tokens, prompts or provider error bodies. Structured logs carry ids, counts, durations, status codes only.
- Secrets only in `.dev.vars` and Cloudflare secrets (`wrangler secret put`). `.dev.vars` is gitignored. Only synthetic data in the repo.
- Input: body size caps, schema validation (reject unknown/oversize fields), timestamp sanity bounds.
- Data rights: `POST /v1/export` and `DELETE /v1/data` planned from Layer 1 schema onward (every table carries `user_id`; R2 keys prefixed by user).
- R2 bucket private; downloads via short-lived authenticated responses only.

### Threat model

| Risk | Mitigation |
|---|---|
| Health data disclosure | auth on all routes, private R2, no payload logging, TLS |
| Cross-user access (IDOR) when multi-user | server-derived `user_id` in one repository layer; tests for cross-tenant reads |
| Leaked ingest token | hashed at rest, per-device, revocable, rate limited |
| Leaked OAuth tokens | encrypted at rest, minimal scopes, never logged |
| Replay / duplicate pushes | idempotent upsert + batch ledger |
| Oversized or malicious import (XML bombs) | streaming parser with limits, body caps, no external entities |
| Prompt injection via imported text | tool output treated as data, minimal fields, no mutating tools without server-side approval |
| LLM invents numbers | tools compute; prompt forbids unsourced numbers; tests assert tool calls and returned data |
| Provider policy change / access revoked | mock connector keeps system working; see RISKS |
| Incomplete deletion | delete-all job enumerates D1, R2 prefix, DO storage, queues, tokens and reports each |

## Observability and operations

- Structured JSON logs (`event`, `source`, `batch_id`, `count`, `duration_ms`, `outcome`); no sensitive fields. Workers Logs on Free retains 3 days (200,000 events/day).
- `GET /health` (authenticated): migration version, binding reachability.
- `GET /v1/sync` doubles as the per-source status view.
- Alerting: when `consecutive_failures >= N` (default 3) the Workflow marks `failing` and sends a notification (channel UNVERIFIED: choose email/webhook/push; start with a status flag surfaced in chat and a webhook).
- Metrics worth watching: D1 rows read/written vs free caps, Queue depth and age, Workers AI neurons, cursor staleness.

## Test plan

- **Unit:** normalizers vs synthetic fixtures; idempotent upsert; cursor encode/decode and seek pagination (ties, late inserts); backoff with seeded RNG; cursor-advance-after-commit logic.
- **Integration (Workers test pool / Miniflare):** same batch posted twice => same row count; partial failure replays; Queue redelivery is harmless.
- **Load script:** generates N synthetic events at configurable volume and batch size, posts them, then asserts zero duplicate `(user, source, external_id)`, expected row count, and p95 latency under a stated budget.
- **Chat agent (non-deterministic LLM):** do not assert prose. Assert (1) which tools were called and their arguments, (2) the structured tool results, (3) that every number in the final text appears in some tool result (a regex check), and (4) that mutating tools are never executed without an approval and server-side authorization. Use a stubbed model returning scripted tool calls for deterministic CI, plus an optional live smoke test.
- **CI (GitHub Actions):** `typecheck`, `lint`, `test` on every push and pull request.

## Verification references

Cloudflare (read 2026-11-09): D1 limits and pricing; Queues delivery guarantees, batching/retries, dead-letter queues; Workflows limits and pricing; Cron Triggers; Workers limits and pricing; R2 pricing; Workers AI Llama 3.3 model page, pricing, limits, function calling; Agents SDK agent class and chat-agent tutorial; `cloudflare/agents-starter` README. Spotify: quota modes, get-recently-played, developer terms and policy. Google Calendar: `events.list`, auth scopes, quotas. Apple: HealthKit overview. Not retrievable: Hevy API docs (404).

## Provider policy note: Spotify

Spotify's current Developer Policy (effective 2025-05-15) prohibits analyzing Spotify Content to create derived listening metrics and using it to train or feed AI models, restricts long-term storage of Spotify Content, and requires deleting data on disconnect. This project stores Spotify plays, aggregates them, and lets an LLM narrate them. The owner has explicitly decided to build the connector anyway for personal use. That decision is recorded here and in RISKS; it is not a claim that the use is permitted. Mitigations kept in the design: official OAuth and API only, no quota circumvention, minimal scope, Spotify rows isolated by `source` so they can be purged, mock connector as fallback. **Disconnect deviates from the policy by default:** `DELETE /v1/connect/spotify` removes tokens and sync state but keeps stored plays unless `?purge=true` is passed. Spotify has no token-revocation endpoint, so the grant itself is removed by the owner at spotify.com/account/apps.
