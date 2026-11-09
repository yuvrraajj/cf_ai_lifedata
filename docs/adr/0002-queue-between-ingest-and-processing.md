# ADR 0002: Queue between ingestion and processing (Layer 3)

Status: accepted. Date: 2026-11-09.

## Context
Pushed data (Apple Health) arrives in bursts from a phone with flaky connectivity. The request handler should return quickly and survive downstream failures. Polled sources do not need a queue.

## Options
1. **Process inline in the request.** Simple, but ties client latency and retries to D1/normalizer failures and the Worker CPU limit.
2. **Queue between receive and process.** Decouples; gives retries, delay, batching, DLQ; costs operations and adds eventual consistency.
3. **Workflow per push.** Durable, but each push becomes a workflow instance and steps, which spends the Free step budget (3,000/day) faster.

## Decision
Option 2 for pushed data and backfill: validate -> archive raw to R2 -> write `ingest_batches` row -> enqueue one message per batch -> consumer normalizes and upserts. Polled connectors use Workflows directly (ADR 0005).

## Consequences
- Cloudflare Queues documents **at-least-once** delivery: duplicates are possible in rare cases, so consumers are idempotent (ADR 0004). An error thrown in the handler retries the whole batch, so ack per message.
- Retries default to 3, then the message goes to the DLQ if configured (otherwise it is deleted). Free retention is 24 h, so a backlog must drain within a day.
- R2, Queue and D1 are not atomic together; the batch ledger plus a reconciler handles "archived but not enqueued".
- Operations are billed per message (write+read+delete = 3 ops); one message per batch keeps cost near zero.
- Ingest returns `202`, so reads can lag the push by seconds.

## Revisit when
Push volume or latency needs change (e.g. queue costs dominate, or exactly-once semantics are required by a new consumer).
