# Prompt history index

The full prompt history is submitted with the Cloudflare application. This file is the index; keep the full prompts and responses (without secrets or real personal data) in `docs/prompt-history/YYYY-MM-DD-topic.md` and link them from the last column when you add them.

| date | goal | outcome | what I changed |
|---|---|---|---|
| 2026-11-09 | Connect the workspace to the GitHub remote | Remote `origin` already pointed at the repo; push dry-run reached it after access was fixed, but was rejected (`fetch first`): remote has commits not present locally | Nothing in the repo; needs a `git pull --rebase` before the first push |
| 2026-11-09 | Plan lifedata-api (architecture, scalability, security, roadmap, ADRs) | Verified Cloudflare/Spotify/Google Calendar docs; found the Spotify policy conflict; owner chose to build Spotify anyway; Hevy and Apple Shortcuts marked UNVERIFIED | Wrote `docs/PLAN.md`, `ROADMAP.md`, `RISKS.md`, `adr/0001-0007`, `.github/copilot-instructions.md`, this file |
| 2026-11-09 | Start implementation (Layer 0) | Planning-only limit lifted by owner; starter merged, `/health` and agent routes authenticated, chat verified on Llama 3.3; found and pinned an `ai-chat`/`agents` mismatch | Commits `87883c3`..`e81b5d1` on `main` |
| 2026-11-09 | Build next steps (Layer 1) | D1 schema, idempotent ingest, signed-cursor pagination, 86 tests on real D1, load script | See the Layer 1 commit |
| 2026-11-09 | Layer 2: Spotify, workflow, tokens, chat tools | AES-GCM token store, PKCE connect flow, sync runner and read-only chat tools; 218 tests. Live Spotify sync confirmed 2026-11-10 (`idle`, no error, events returned). Later fixes addressed Workers `fetch` invocation and invalid guessed event-type filters. | `src/connectors/spotify*.ts`, `src/sync/*`, `src/api/connect.ts`, `src/api/sync.ts`, `src/ai/tools.ts`, ADR 0008, migration 0002 |
| 2026-11-10 | Start Layer 3 with Apple Health sample mapping | Added owner-managed source-scoped ingest tokens and a pure normalizer for the Shortcuts details reported by the owner; deterministic fallback id because no identifier appeared in the detail list. 234 tests, build and local migration passed. Actual serialization and end-to-end push remain unverified. | `src/db/ingest-tokens.ts`, `src/api/ingest-tokens.ts`, `src/connectors/apple-health.ts`, migration 0003, ingest route auth |
