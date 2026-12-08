# Agent handoff

Updated: 2026-12-06. Keep this file short; replace stale facts rather than appending a diary.

## Resume
- Read this file, then `git status --short`; preserve the owner's uncommitted changes.
- Follow `.github/copilot-instructions.md`. Read architecture docs only for architecture changes.
- At session end update current work, verification and the next concrete step here; significant sessions also go in `PROMPTS.md` (repo root; required for submission).
- Never commit or push unless requested. Never read or print secrets or real health data into agent context.

## State
- Layers 0-2 implemented: authenticated API/chat, D1 events, Spotify OAuth/sync Workflow, read-only SQL-computed chat tools. Live Spotify sync was confirmed 2026-11-10 (roadmap record, not rechecked this session).
- Layer 3 is a D1-only Apple Health implementation in the existing dirty worktree. Queue consumers are deleted; do not restore the superseded R2/Queue design.
- Remote migrations were current at deployment. D1-only Apple Health code deployed 2026-11-15 at `https://lifedata-api.yuvraj-bais29.workers.dev`, revision `3de4b13d-f97a-4434-9f81-9d24da6f44e4`. Production owner token rotated afterward; do not record its value. Unauthenticated Apple Health POST returned 401.
- Layer 4 (rollups, richer tools, digest, export/delete) remains mostly unimplemented. Dashboard UI + APIs and 8 Apple Health metrics (below) deployed 2026-12-06, version `e1f234b0-46b6-4d6a-9c7b-cfd7bcba9b45`; unauthenticated `/v1/dashboard/overview` returned 401, root page 200.

## Dashboard (deployed 2026-12-06)
- Frontend: `src/ui/shell.tsx` (token gate, `#tab/arg` hash tabs: overview, health, music, insights, status, chat), `src/ui/views/*`, custom SVG charts `src/ui/charts/` (pure helpers in `scale.ts`), `src/ui/api.ts` (`useApi`, Authorization header, 401 signs out). `src/app.tsx` is now only the lazily loaded chat (`ChatTab`). No chart library by choice.
- APIs (owner token): `GET /v1/dashboard/overview`, `/v1/metrics` (registry + `lastSampleAt`; UI hides metrics never sent; deployed 2026-12-08 as `9de91ce9`), `/v1/metrics/daily?metric=&from=&to=`, `/v1/music/summary?from=&to=`, `/v1/insights?from=&to=`. Dates are inclusive India-time `YYYY-MM-DD`, max 400 days; empty days are null. Code: `src/api/dashboard.ts`, `src/db/dashboard.ts`, `src/core/days.ts` (fixed +05:30), `src/core/insights.ts` (Pearson, min 7 days).
- Metric registry `src/core/health-metrics.ts`: step_count, active_energy (kcal), walking_running_distance (m), heart_rate/resting_heart_rate (count/min, avg/min/max), body_mass (kg, latest), sleep_analysis (stage in `payload.category`, value null, counted on end day), workout (value = minutes from dates). Known metrics convert units and reject unknown units or missing values; unknown types still ingest generically. Shortcut labels/units/stage strings are UNVERIFIED.
- 422 from Apple Health ingest now includes `index` and `reason` (never values).
- Chat: `daily_metric` tool and all metric types in filters.

## Current work
- Apple Health setup: `docs/APPLE_HEALTH_SHORTCUT.md`.
- Contract: `POST /v1/ingest/apple_health`, device bearer token only, JSON `{samples}` with optional `batchId`; synchronous `200`, `status: processed`. Maximum 500 samples / 1 MiB; start with one Steps sample. User cannot find Generate UUID: omit `batchId` for initial setup; server generates it. Never require an unverified phone action.
- Dates must be explicitly formatted ISO 8601. `Steps` normalizes to `step_count`. Sample IDs are deterministic fallbacks, not HealthKit UUIDs; identical samples can collide and overlapping device sources can overcount totals.
- Stable batch ID + unchanged body supports replay. Device tokens cannot read events or chat. Owner token manages tokens and verifies events.
- Relevant code: `src/api/apple-health-ingest.ts`, `src/connectors/apple-health.ts`, `src/api/ingest-tokens.ts`; tests: `test/apple-health-ingest.test.ts`, `test/apple-health.test.ts`, `test/ingest-tokens-api.test.ts`.

## Verification and next step
- 2026-12-06 local check after dashboard: 258 tests, typecheck, lint and build pass. Build: dashboard entry ~255 kB; chat chunk ~1.27 MB lazy (still triggers the size warning). Token gate rendered in browser; signed-in tabs not visually verified by the agent (needs owner token). Deployed after owner approval; committed locally on `main`, not pushed.
- CI uses Node 24 and `npm ci`; `package-lock.json` is tracked. Remote CI/deployment not checked.
- Documentation gap: `docs/RISKS.md` is referenced but absent. Do not invent its contents; resolve before the next architecture change.
- Local server was started at `http://127.0.0.1:5173`; root returned 200, unauthenticated `/health` returned 401. Check it is still running on resume; async terminals start at the workspace root, so explicitly `cd lifedata-api` before starting a new server.
- User reports the iPhone one-sample Shortcut request works and confirmed the event through the owner-authenticated events query. This is user-reported, not independently checked; do not record health data.
- User reports a two-item request works in a duplicate Shortcut: one Health sample plus one fixed synthetic Dictionary. This is user-reported, not independently checked. The original phone workaround sends one request per sample inside the repeat with a limit of 1.
- Dynamic batching: user reports the constructed Dictionary (`samples` set to Repeat Results), text conversion and File-body request work after fixing Content-Type, and subsequently confirmed the batch works. User-reported, not independently checked. Next: verify replay and unattended/locked-phone operation; don't assume re-querying overlapping windows guarantees retries.
- Next: owner runs the combined multi-metric Shortcut against production and reports `received` or `index`/`reason`; fix any unit/stage aliases it reveals; owner checks every tab (light/dark, 7/30/90 days). Verify replay and unattended/locked-phone Shortcut runs.
- Submission (Cloudflare AI assignment): README rewritten with requirement mapping and run instructions; `PROMPTS.md` moved to repo root with prompts recovered from session history (secrets redacted). Remaining owner actions: rename GitHub repo with `cf_ai_` prefix (then `git remote set-url`), push, confirm CI. `docs/RISKS.md` is still missing (referenced by PLAN/ROADMAP).
- Gates: `npm run check`, `npm run build`. Focused: `npm test -- test/dashboard.test.ts test/apple-health.test.ts test/apple-health-ingest.test.ts test/ui-helpers.test.ts test/tools.test.ts`.
- Runtime pins: keep `@cloudflare/ai-chat` at 0.9.3 until upgraded with Agents; Workers AI stream-dedupe shim has an upstream-fix canary test.