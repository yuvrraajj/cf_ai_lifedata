# ADR 0004: Idempotency lives in the database key

Status: accepted. Date: 2026-11-09.

## Context
Duplicates arise from re-running syncs, duplicate pushes, Queue redelivery (at-least-once), and Workflow step retries. Re-running anything must never create duplicates or double count.

## Options
1. **Check then insert in application code.** Racy under concurrency and retries.
2. **Idempotency keys only at the HTTP layer** (e.g. `Idempotency-Key` header). Covers client retries but not queue redelivery, sync overlaps, or backfill vs incremental overlap.
3. **Natural key as the primary key** with `INSERT ... ON CONFLICT DO UPDATE` (upsert) at the store, plus a batch ledger for whole-batch replays.

## Decision
Option 3 with a layer of option 2: `PRIMARY KEY (user_id, source, external_id)`; upsert updates only if content changed (`WHERE excluded.payload <> events.payload OR ...`) and bumps `updated_at`. Whole-batch idempotency uses `ingest_batches.batch_id` (client-supplied or content hash). `external_id` is defined per source and must be stable (documented in PLAN).

## Consequences
- Safe under any retry, redelivery, overlap or replay: the last write for a key wins; identical writes are no-ops.
- Source ids must be genuinely stable; where a source lacks one (Apple Health via Shortcuts, no identifier appeared in the owner's inspected detail list), a deterministic composite of (type, start, end, value, unit, source) is used. Identical samples can collide and corrections can look like new events; this remains a documented tradeoff until the actual output is confirmed.
- Rollups must be recomputed from events, not incremented, so a redelivered event cannot double count (PLAN: rollups).
- Index writes count as D1 rows written, so no-op upserts that avoid rewriting rows save write budget.
- Tenant isolation is built in: `user_id` leads the key.

## Revisit when
A source offers true versioned changes (use its version field to resolve conflicts instead of last-write-wins).
