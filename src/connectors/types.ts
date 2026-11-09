import type { CanonicalEvent, SourceId } from "../core/event.js";

export interface Page<Raw> {
  items: Raw[];
  /** Opaque provider cursor for the next page; null when the traversal is complete. */
  nextCursor: string | null;
  /** Cursor to persist once this page is committed, when it differs from `nextCursor` (e.g. on the final page). */
  checkpoint?: string | null;
}

export interface SyncContext {
  userId: string;
  signal?: AbortSignal;
}

export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
    /** Stable machine-readable reason such as `invalid_grant`; safe to store and log. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}

export interface Connector<Raw = unknown> {
  readonly source: SourceId;
  connect?(ctx: SyncContext): Promise<void>;
  backfill(ctx: SyncContext, cursor: string | null): Promise<Page<Raw>>;
  incrementalSync(ctx: SyncContext, cursor: string | null): Promise<Page<Raw>>;
  /** Pure: no I/O, no clock, no randomness. */
  normalize(raw: Raw): CanonicalEvent[];
}
