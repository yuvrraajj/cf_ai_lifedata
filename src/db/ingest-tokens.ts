import { sha256Hex } from "./batches.js";
import type { SourceId } from "../core/event.js";

export type PushSource = SourceId;

export interface IngestTokenRow {
  tokenId: string;
  source: PushSource;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export async function createIngestToken(
  db: D1Database,
  userId: string,
  tokenId: string,
  source: PushSource,
  token: string,
  label: string,
  now: number,
): Promise<void> {
  const hash = await sha256Hex(token);
  await db
    .prepare(
      `INSERT INTO ingest_tokens (user_id, token_id, source, token_hash, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(userId, tokenId, source, hash, label, now)
    .run();
}

/** Atomically marks the token used and returns its server-owned user id if active and source-matched. */
export async function authenticateIngestToken(db: D1Database, token: string, source: string, now: number): Promise<string | null> {
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `UPDATE ingest_tokens SET last_used_at = ?
       WHERE token_hash = ? AND source = ? AND revoked_at IS NULL
       RETURNING user_id`,
    )
    .bind(now, hash, source)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

export async function listIngestTokens(db: D1Database, userId: string): Promise<IngestTokenRow[]> {
  const { results } = await db
    .prepare(
      `SELECT token_id, source, label, created_at, last_used_at, revoked_at
       FROM ingest_tokens WHERE user_id = ? ORDER BY created_at DESC, token_id`,
    )
    .bind(userId)
    .all<{ token_id: string; source: PushSource; label: string; created_at: number; last_used_at: number | null; revoked_at: number | null }>();
  return results.map((r) => ({
    tokenId: r.token_id,
    source: r.source,
    label: r.label,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
  }));
}

export async function revokeIngestToken(db: D1Database, userId: string, tokenId: string, now: number): Promise<boolean> {
  const result = await db
    .prepare("UPDATE ingest_tokens SET revoked_at = ? WHERE user_id = ? AND token_id = ? AND revoked_at IS NULL")
    .bind(now, userId, tokenId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}
