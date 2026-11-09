# ADR 0001: D1 for canonical events (not Durable Object SQLite)

Status: accepted. Date: 2026-11-09.

## Context
Need durable relational storage for normalized events, sync state, rollups and batch ledger; queried by a REST API, chat tools, and scheduled jobs. Both D1 and Durable Object (DO) SQLite are SQLite-based.

## Options
1. **D1.** Managed SQLite, reachable from any Worker, Workflow, Queue consumer, via binding; Time Travel backups (7 days Free, 30 Paid); `batch()` for multi-statement requests; per-database 500 MB Free / 10 GB Paid; each database is single-threaded (query duration bounds throughput).
2. **DO SQLite.** One object owns its data; strongly consistent, co-located with compute, no network hop, transactional with in-object code; but every access must go through that one object (a serialization point and single location), harder to query from independent Workers/Workflows, no built-in point-in-time restore equivalent noted here.
3. **Both:** D1 for data, DO SQLite for chat state.

## Decision
Option 3. Canonical events, sync state, rollups and batch ledger live in D1. The Agents SDK stores conversation state in the agent's DO SQLite because that is how the SDK works.

## Consequences
- The REST API, Workflows, and consumers all use the same store without an RPC hop through one object.
- Per-user databases are a documented growth path (D1 is described as designed for per-tenant databases).
- Single-threaded per database: batch writes with `db.batch()`, keep queries indexed, watch for "overloaded" errors.
- Chat history and life data are separate stores, so delete-all must cover both.
- Free caps: 500 MB/database; plan retention and R2 cold storage.

## Revisit when
Write bursts saturate one database, or strict per-tenant transactional workloads appear (consider DO SQLite per tenant).
