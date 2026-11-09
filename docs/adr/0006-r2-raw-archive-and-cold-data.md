# ADR 0006: R2 raw archive and cold storage

Status: accepted. Date: 2026-11-09.

## Context
Normalizers and schemas will change. Without the original payloads, fixing a normalizer cannot repair historical data. D1 is limited (500 MB per database on Free) and is the wrong home for bulky raw JSON and XML.

## Options
1. **Keep only normalized rows.** Smallest, but irreversible loss of source fidelity.
2. **Store raw JSON in a D1 column.** Simple, but bloats D1 and hits row size (2 MB) and database caps.
3. **Archive raw payloads in R2** keyed `user/source/yyyy/mm/dd/batch_id.json`, with `sha256` and `schema_ver` recorded in `ingest_batches`.

## Decision
Option 3 for pushed batches and backfill chunks (Layer 3). R2 also holds aged monthly event snapshots once compacted. The bucket is private; access only through the Worker. Raw objects expire by lifecycle rule (default 90 days, configurable).

## Consequences
- Re-normalization: replay archived batches through the new normalizer; upserts are idempotent (ADR 0004).
- R2 Free tier: 10 GB-month storage, 1M Class A (writes) and 10M Class B (reads) per month; deletes are free; egress free.
- Archive write happens before enqueue; if enqueue fails the batch stays `received` and the reconciler retries.
- Privacy: raw health data is the most sensitive artifact; no public access, per-user prefix, purged by delete-all.
- **Spotify exception:** Spotify's terms restrict storing Spotify Content long term, so Spotify raw payloads are not archived by default (RISKS R1, R11).
- Large exports must be chunked: do not buffer a full export in a Worker.

## Revisit when
Raw volume nears the free allowance, or compliance needs shorter retention.
