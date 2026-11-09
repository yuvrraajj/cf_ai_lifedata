import { SCHEMA_VERSION, type CanonicalEvent } from "../core/event.js";
import { ConnectorError, type Connector, type Page, type SyncContext } from "./types.js";

export type MockKind = "play" | "workout" | "steps";

export interface MockRaw {
  id: string;
  kind: MockKind;
  ts: number;
  durationMs: number;
  amount: number;
}

export interface MockOptions {
  seed: number;
  total: number;
  pageSize: number;
  /** Epoch ms of the first record. */
  startAt: number;
  /** Every Nth record repeats the previous one (same id) to exercise idempotency. Must be >= 2. */
  duplicateEvery?: number;
  /** Page index (0-based) that throws a retryable error. */
  failOnPage?: number;
}

const KINDS: readonly MockKind[] = ["play", "workout", "steps"];
const SPACING_MS = 5 * 60_000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MockConnector implements Connector<MockRaw> {
  readonly source = "mock" as const;

  constructor(private readonly opts: MockOptions) {
    if (opts.duplicateEvery !== undefined && opts.duplicateEvery < 2) {
      throw new RangeError("duplicateEvery must be >= 2");
    }
    if (opts.pageSize < 1) throw new RangeError("pageSize must be >= 1");
  }

  backfill(ctx: SyncContext, cursor: string | null): Promise<Page<MockRaw>> {
    return this.page(ctx, cursor);
  }

  incrementalSync(ctx: SyncContext, cursor: string | null): Promise<Page<MockRaw>> {
    return this.page(ctx, cursor);
  }

  normalize(raw: MockRaw): CanonicalEvent[] {
    const base = { source: "mock" as const, externalId: raw.id, startAt: raw.ts, schemaVer: SCHEMA_VERSION };
    switch (raw.kind) {
      case "play":
        return [{ ...base, type: "track_play", endAt: raw.ts + raw.durationMs, value: raw.durationMs / 1000, unit: "s", payload: { synthetic: true } }];
      case "workout":
        return [{ ...base, type: "workout", endAt: raw.ts + raw.durationMs, value: raw.durationMs / 60_000, unit: "min", payload: { synthetic: true } }];
      case "steps":
        return [{ ...base, type: "steps", endAt: null, value: raw.amount, unit: "count", payload: { synthetic: true } }];
    }
  }

  private async page(ctx: SyncContext, cursor: string | null): Promise<Page<MockRaw>> {
    void ctx;
    const { total, pageSize } = this.opts;
    const start = this.parseCursor(cursor);
    if (this.opts.failOnPage !== undefined && Math.floor(start / pageSize) === this.opts.failOnPage) {
      throw new ConnectorError("synthetic transient failure", true, 100);
    }
    const end = Math.min(start + pageSize, total);
    const items: MockRaw[] = [];
    for (let i = start; i < end; i++) items.push(this.record(i));
    return { items, nextCursor: end < total ? String(end) : null };
  }

  // Cursors come from callers, so they are validated rather than trusted.
  private parseCursor(cursor: string | null): number {
    if (cursor === null) return 0;
    if (!/^\d{1,9}$/.test(cursor)) throw new ConnectorError("invalid cursor", false);
    const n = Number(cursor);
    if (n > this.opts.total) throw new ConnectorError("cursor out of range", false);
    return n;
  }

  private record(i: number): MockRaw {
    const dup = this.opts.duplicateEvery;
    const index = dup !== undefined && i > 0 && i % dup === 0 ? i - 1 : i;
    const rng = mulberry32((this.opts.seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0);
    const kind = KINDS[Math.floor(rng() * KINDS.length)] as MockKind;
    return {
      id: `mock-${this.opts.seed}-${index}`,
      kind,
      ts: this.opts.startAt + index * SPACING_MS,
      durationMs: 30_000 + Math.floor(rng() * 3_600_000),
      amount: 1 + Math.floor(rng() * 2_000),
    };
  }
}
