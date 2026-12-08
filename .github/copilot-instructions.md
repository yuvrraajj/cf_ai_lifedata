# Copilot instructions for lifedata-api

Read `docs/AGENT_CONTEXT.md` first when resuming. Keep its state, verification and next step current at session end; keep it concise and free of secrets or personal data.

Single-user personal life-data backend on Cloudflare (TypeScript). Read `docs/PLAN.md`, `docs/ROADMAP.md`, `docs/RISKS.md` and `docs/adr/` before changing architecture.

## Stack
- Cloudflare Workers, D1 (canonical events), Workflows (sync orchestration), Queues + DLQ and R2 (push ingest, raw archive; Layer 3), Cron Triggers, Agents SDK (`AIChatAgent`, chat state in its Durable Object), Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.
- TypeScript strict, ESM, Vitest, ESLint. CI: typecheck, lint, test on every push.

## Conventions
- Connectors implement `Connector` (backfill, incrementalSync with cursor, pure `normalize`). Normalizers are pure: no I/O, no clock, no randomness; test against saved synthetic fixtures.
- Canonical events are keyed `(user_id, source, external_id)`. Writes are idempotent upserts. Never check-then-insert.
- Every query takes a server-derived `user_id` through the repository layer. Never trust a client-supplied user id or cursor contents.
- Persist a provider cursor only after the events it covers are committed.
- Retries: full-jitter exponential backoff; honour `Retry-After`; do not retry permanent errors.
- Pagination is cursor/keyset, never offset.
- Rollups are recomputed from events, never incremented.
- Queue consumers must tolerate redelivery (at-least-once) and ack per message.

## Chat agent: tools compute, the LLM narrates
- All totals, trends and correlations come from SQL or code and are returned to the model as structured data. The model must not invent or calculate numbers.
- Tools are typed and parameterized; no model-written SQL.
- Any tool that mutates data uses `needsApproval` AND the server re-authorizes on execution.
- Tests assert tool calls, arguments and returned data, not prose.

## Security and data
- Never commit secrets or real personal data. Secrets live only in `.dev.vars` (gitignored) and Cloudflare secrets. Only synthetic data in fixtures.
- Never log tokens, payloads, prompts, or provider error bodies. Log ids, counts, durations, outcomes.
- Authenticate every endpoint including `/health`. Encrypt stored OAuth tokens. Use least-privilege scopes.
- Keep export and delete-all in mind for every new table or store.

## Working rules
- Verify Cloudflare/provider APIs, config syntax, model IDs and limits against current official docs before using them. If you cannot verify, mark it **UNVERIFIED** and say what to check. Never invent APIs.
- Spotify use conflicts with its current developer policy (see RISKS R1); it is an owner-accepted risk. Do not circumvent quotas or access controls; keep Spotify data purgeable by `source`.
- Keep changes small and tied to the current roadmap layer. Add a row to `PROMPTS.md` (repo root) for significant sessions.
