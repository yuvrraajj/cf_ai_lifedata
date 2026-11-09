import type { CanonicalEvent, SourceId } from "../core/event.js";

export interface Page<Raw> {
  items: Raw[];
  /** Opaque provider cursor; null when the traversal is complete. */
  nextCursor: string | null;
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
