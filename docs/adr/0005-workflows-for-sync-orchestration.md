# ADR 0005: Cron starts Workflows for sync orchestration

Status: accepted. Date: 2026-11-09.

## Context
Polled connectors (Spotify, Hevy, Calendar) must run on a schedule, survive failures mid-run, retry with backoff, and not lose or skip data.

## Options
1. **Cron handler does the whole sync.** Simple; a crash loses progress; long runs limited by Cron invocation (15 min wall, 10 ms CPU on Free); retry logic is hand-rolled.
2. **Cron enqueues messages; Queue consumer syncs.** Good for fan-out; per-message retry, but multi-step state and cursor handling are manual.
3. **Cron triggers a Workflow per source run.** Durable steps, automatic persistence between steps, per-step retries with backoff, instance state and logs; Workflows are available on the Free plan (3,000 steps/day, 100 concurrent instances, 3 days retention).
4. **Durable Object alarms.** Possible but lower-level.

## Decision
Option 3. The Cron handler only creates a Workflow instance with a deterministic id (`source:scheduledTime`) so a duplicate trigger is rejected or deduplicated. Steps: acquire lease -> fetch page(s) -> normalize -> upsert -> persist cursor -> release lease. Cursor is saved after the upsert step.

## Consequences
- A crash between upsert and cursor save re-fetches the same page; idempotent upsert (ADR 0004) makes that harmless.
- Retries: use per-step retry config (limit/delay/backoff); jitter added in code because a native jitter option is not documented (verify config syntax at implementation).
- Step results are limited to 1 MiB, so pages must be small or written to D1/R2 inside the step rather than returned.
- Steps count against the Free daily budget; estimate 4 steps per run.
- Cron Triggers: max 5 per account on Free; Workflows also support their own `schedules` (verify the Wrangler version supports it).
- A lease in `sync_state` prevents overlapping runs of the same source.

## Revisit when
Many users make per-user fan-out necessary (add a Queue between a scheduler and Workflow starters, with per-provider rate budgets).
