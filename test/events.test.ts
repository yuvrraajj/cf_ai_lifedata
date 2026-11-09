import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { countEvents, listEvents, upsertEvents, type EventRow, type Position } from "../src/db/events.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { ev, T0 } from "./helpers/events.js";

let t: TestDb;
const A = "user-a";
const B = "user-b";
const NOW = 2_000_000_000_000;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  await t.db.prepare("DELETE FROM events").run();
});

async function drain(user: string, asOf: number, limit: number, filters = {}): Promise<EventRow[]> {
  const all: EventRow[] = [];
  let after: Position | undefined;
  for (;;) {
    const page = await listEvents(t.db, user, { filters, limit, asOf, ...(after ? { after } : {}) });
    all.push(...page.items);
    const last = page.items.at(-1);
    if (!page.hasMore || !last) return all;
    after = { startAt: last.startAt, source: last.source, externalId: last.externalId };
  }
}

describe("upsertEvents idempotency", () => {
  it("writing the same batch twice yields the same row count and no changes the second time", async () => {
    const batch = [ev(1), ev(2), ev(3)];
    expect(await upsertEvents(t.db, A, batch, NOW)).toEqual({ received: 3, changed: 3 });
    expect(await upsertEvents(t.db, A, batch, NOW + 1000)).toEqual({ received: 3, changed: 0 });
    expect(await countEvents(t.db, A)).toBe(3);
  });

  it("treats NULL fields as equal so unchanged rows are not rewritten", async () => {
    const e = ev(1, { endAt: null, unit: null, value: null });
    await upsertEvents(t.db, A, [e], NOW);
    expect((await upsertEvents(t.db, A, [e], NOW + 1)).changed).toBe(0);
  });

  it("updates a changed event in place and keeps its first ingestion time", async () => {
    await upsertEvents(t.db, A, [ev(1, { value: 10 })], NOW);
    const res = await upsertEvents(t.db, A, [ev(1, { value: 99 })], NOW + 5000);
    expect(res.changed).toBe(1);
    const { items } = await listEvents(t.db, A, { filters: {}, limit: 10, asOf: NOW + 10_000 });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ value: 99, ingestedAt: NOW });
  });

  it("de-duplicates repeats inside a single batch", async () => {
    await upsertEvents(t.db, A, [ev(1), ev(1), ev(1)], NOW);
    expect(await countEvents(t.db, A)).toBe(1);
  });

  it("is atomic: one invalid row rolls back the whole batch", async () => {
    const bad = ev(2, { startAt: T0 + 10, endAt: T0 });
    await expect(upsertEvents(t.db, A, [ev(1), bad, ev(3)], NOW)).rejects.toThrow();
    expect(await countEvents(t.db, A)).toBe(0);
  });
});

describe("tenant isolation", () => {
  it("never returns another user's rows, even for identical external ids", async () => {
    await upsertEvents(t.db, A, [ev(1), ev(2)], NOW);
    await upsertEvents(t.db, B, [ev(1)], NOW);
    expect(await countEvents(t.db, A)).toBe(2);
    expect(await countEvents(t.db, B)).toBe(1);
    expect(await drain("user-c", NOW, 10)).toEqual([]);
    expect((await drain(B, NOW, 10)).map((r) => r.externalId)).toEqual([ev(1).externalId]);
  });
});

describe("keyset pagination", () => {
  it("returns each of 1,000 events exactly once when every event shares one timestamp", async () => {
    const events = Array.from({ length: 1000 }, (_, i) => ev(i, { startAt: T0 }));
    for (let i = 0; i < events.length; i += 500) await upsertEvents(t.db, A, events.slice(i, i + 500), NOW);

    const rows = await drain(A, NOW, 137);
    const ids = rows.map((r) => r.externalId);
    expect(ids).toHaveLength(1000);
    expect(new Set(ids).size).toBe(1000);
    expect(ids).toEqual([...ids].sort());
  });

  it("orders by time first, then source and id", async () => {
    await upsertEvents(t.db, A, [ev(3), ev(1), ev(2)], NOW);
    expect((await drain(A, NOW, 2)).map((r) => r.value)).toEqual([1, 2, 3]);
  });

  it("is not disturbed by rows inserted mid-traversal when the watermark is held", async () => {
    const initial = Array.from({ length: 10 }, (_, i) => ev(i * 10));
    await upsertEvents(t.db, A, initial, NOW);

    const first = await listEvents(t.db, A, { filters: {}, limit: 4, asOf: NOW });
    const last = first.items.at(-1) as EventRow;
    // New rows land inside the range not yet traversed, ingested after the watermark.
    await upsertEvents(t.db, A, [ev(45), ev(55), ev(65)], NOW + 1);

    const rest: EventRow[] = [];
    let after: Position = { startAt: last.startAt, source: last.source, externalId: last.externalId };
    for (;;) {
      const page = await listEvents(t.db, A, { filters: {}, limit: 4, asOf: NOW, after });
      rest.push(...page.items);
      const tail = page.items.at(-1);
      if (!page.hasMore || !tail) break;
      after = { startAt: tail.startAt, source: tail.source, externalId: tail.externalId };
    }
    const seen = [...first.items, ...rest].map((r) => r.value);
    expect(seen).toEqual(initial.map((e) => e.value));
    expect((await drain(A, NOW + 2, 100)).map((r) => r.value)).toHaveLength(13);
  });

  it("applies from (inclusive), to (exclusive), source and type filters", async () => {
    await upsertEvents(
      t.db,
      A,
      [ev(1), ev(2), ev(3, { type: "workout" }), ev(4, { source: "hevy" }), ev(5)],
      NOW,
    );
    const range = await drain(A, NOW, 10, { from: ev(2).startAt, to: ev(5).startAt });
    expect(range.map((r) => r.value)).toEqual([2, 3, 4]);
    expect((await drain(A, NOW, 10, { type: "workout" })).map((r) => r.value)).toEqual([3]);
    expect((await drain(A, NOW, 10, { source: "hevy" })).map((r) => r.value)).toEqual([4]);
  });

  it("round-trips payload JSON", async () => {
    await upsertEvents(t.db, A, [ev(1, { payload: { a: [1, 2], b: { c: "x" } } })], NOW);
    expect((await drain(A, NOW, 10))[0]?.payload).toEqual({ a: [1, 2], b: { c: "x" } });
  });
});
