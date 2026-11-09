# ADR 0003: Cursor (keyset) pagination over offset

Status: accepted. Date: 2026-11-09.

## Context
`GET /v1/events` serves time-ordered data that grows and receives late and duplicate arrivals while a client pages through it.

## Options
1. **Offset/limit.** Simple, random access to pages. But the database must scan and skip `offset` rows (cost grows with depth; on D1 that is rows read, which is billed and limited), and concurrent inserts shift rows so items repeat or are skipped.
2. **Cursor / keyset.** Seek from the last row's sort key using an index; cost per page is constant; stable when ordering keys are unique and tie-broken.
3. **Time-window only.** Fragile with ties and late data.

## Decision
Keyset on `(start_at, source, external_id)` (unique per user because of the primary key), carried in an opaque, signed cursor that also holds an `as_of` ingestion watermark and a hash of the filters. Query: `WHERE user_id = ? AND (start_at, source, external_id) > (?, ?, ?) AND ingested_at <= ? ORDER BY start_at, source, external_id LIMIT ?` using the `events_time` index.

## Consequences
- No jumping to page N; acceptable for a timeline and chat tools.
- The `as_of` watermark means rows ingested after the first page are not seen by this traversal; they appear in a new one.
- Tie-breaking by `source, external_id` makes order total; tests cover many events sharing one timestamp.
- Signing the cursor prevents clients crafting cross-user or filter-changing cursors; cursor must not be trusted for `user_id`, which always comes from auth.
- Changing sort order requires a new index and cursor version.

## Revisit when
A UI needs numbered pages or arbitrary jumps (add a separate count/summary endpoint rather than offset).
