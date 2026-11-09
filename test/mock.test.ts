import { describe, expect, it } from "vitest";
import fixture from "./fixtures/mock-normalize.json" with { type: "json" };
import { validateEvent } from "../src/core/event.js";
import { MockConnector, type MockRaw } from "../src/connectors/mock.js";
import { ConnectorError, type SyncContext } from "../src/connectors/types.js";

const ctx: SyncContext = { userId: "user-test" };
const base = { seed: 42, total: 25, pageSize: 10, startAt: 1_700_000_000_000 };

async function drain(connector: MockConnector): Promise<MockRaw[]> {
  const all: MockRaw[] = [];
  let cursor: string | null = null;
  do {
    const page = await connector.incrementalSync(ctx, cursor);
    all.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return all;
}

describe("MockConnector", () => {
  it("is deterministic for the same seed and differs across seeds", async () => {
    const a = await drain(new MockConnector(base));
    const b = await drain(new MockConnector(base));
    const c = await drain(new MockConnector({ ...base, seed: 43 }));
    expect(a).toEqual(b);
    expect(c).not.toEqual(a);
  });

  it("returns every record exactly once across pages", async () => {
    const items = await drain(new MockConnector(base));
    expect(items).toHaveLength(25);
    expect(new Set(items.map((i) => i.id)).size).toBe(25);
  });

  it("emits repeated ids when duplicateEvery is set", async () => {
    const items = await drain(new MockConnector({ ...base, duplicateEvery: 5 }));
    expect(items).toHaveLength(25);
    expect(new Set(items.map((i) => i.id)).size).toBe(25 - 4);
  });

  it("fails retryably on the configured page", async () => {
    const connector = new MockConnector({ ...base, failOnPage: 1 });
    const first = await connector.incrementalSync(ctx, null);
    const err = await connector.incrementalSync(ctx, first.nextCursor).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectorError);
    expect((err as ConnectorError).retryable).toBe(true);
  });

  it("rejects malformed or out-of-range cursors as permanent errors", async () => {
    const connector = new MockConnector(base);
    for (const bad of ["abc", "-1", "1e3", "26"]) {
      const err = await connector.incrementalSync(ctx, bad).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConnectorError);
      expect((err as ConnectorError).retryable).toBe(false);
    }
  });

  it("rejects invalid options", () => {
    expect(() => new MockConnector({ ...base, duplicateEvery: 1 })).toThrow(RangeError);
    expect(() => new MockConnector({ ...base, pageSize: 0 })).toThrow(RangeError);
  });
});

describe("normalize", () => {
  const connector = new MockConnector(base);

  it.each(fixture.cases)("matches the saved fixture for $raw.id", ({ raw, expected }) => {
    expect(connector.normalize(raw as MockRaw)).toEqual(expected);
  });

  it("is pure: repeated calls give equal results", async () => {
    const [raw] = await drain(connector);
    expect(connector.normalize(raw as MockRaw)).toEqual(connector.normalize(raw as MockRaw));
  });

  it("produces only valid canonical events", async () => {
    for (const raw of await drain(connector)) {
      for (const event of connector.normalize(raw)) expect(validateEvent(event)).toEqual([]);
    }
  });
});
