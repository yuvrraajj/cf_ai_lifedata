import { decryptString, encryptString, type Keyring } from "../core/crypto.js";

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  scope: string | null;
  authorizedAt: number;
}

const aad = (userId: string, source: string) => `${userId}:${source}`;

export async function saveTokens(
  db: D1Database,
  userId: string,
  source: string,
  tokens: StoredTokens,
  keyring: Keyring,
  now: number,
): Promise<void> {
  const { blob, version } = await encryptString(
    JSON.stringify({ a: tokens.accessToken, r: tokens.refreshToken }),
    keyring,
    aad(userId, source),
  );
  await db
    .prepare(
      `INSERT INTO provider_tokens
         (user_id, source, ciphertext, key_version, scope, access_expires_at, authorized_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, source) DO UPDATE SET
         ciphertext = excluded.ciphertext, key_version = excluded.key_version, scope = excluded.scope,
         access_expires_at = excluded.access_expires_at, authorized_at = excluded.authorized_at,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, source, blob, version, tokens.scope, tokens.accessExpiresAt, tokens.authorizedAt, now)
    .run();
}

/** Returns null when nothing is stored; throws `decrypt_failed` if the row cannot be decrypted. */
export async function loadTokens(
  db: D1Database,
  userId: string,
  source: string,
  keyring: Keyring,
): Promise<StoredTokens | null> {
  const row = await db
    .prepare(
      `SELECT ciphertext, key_version, scope, access_expires_at, authorized_at
       FROM provider_tokens WHERE user_id = ? AND source = ?`,
    )
    .bind(userId, source)
    .first<{ ciphertext: string; key_version: number; scope: string | null; access_expires_at: number; authorized_at: number }>();
  if (!row) return null;
  const plain = await decryptString(row.ciphertext, row.key_version, keyring, aad(userId, source));
  let parsed: { a?: unknown; r?: unknown };
  try {
    parsed = JSON.parse(plain) as { a?: unknown; r?: unknown };
  } catch {
    throw new Error("decrypt_failed");
  }
  if (typeof parsed.a !== "string" || typeof parsed.r !== "string") throw new Error("decrypt_failed");
  return {
    accessToken: parsed.a,
    refreshToken: parsed.r,
    accessExpiresAt: row.access_expires_at,
    scope: row.scope,
    authorizedAt: row.authorized_at,
  };
}

export async function deleteTokens(db: D1Database, userId: string, source: string): Promise<void> {
  await db.prepare("DELETE FROM provider_tokens WHERE user_id = ? AND source = ?").bind(userId, source).run();
}

export async function listConnectedSources(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT source FROM provider_tokens WHERE user_id = ? ORDER BY source")
    .bind(userId)
    .all<{ source: string }>();
  return results.map((r) => r.source);
}

export interface OAuthState {
  userId: string;
  source: string;
  codeVerifier: string;
}

export async function createOAuthState(
  db: D1Database,
  state: string,
  s: OAuthState,
  expiresAt: number,
): Promise<void> {
  await db
    .prepare("INSERT INTO oauth_states (state, user_id, source, code_verifier, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(state, s.userId, s.source, s.codeVerifier, expiresAt)
    .run();
}

/** Single use: the row is deleted as it is read, so a replayed callback finds nothing. */
export async function consumeOAuthState(db: D1Database, state: string, now: number): Promise<OAuthState | null> {
  await db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").bind(now).run();
  const row = await db
    .prepare("DELETE FROM oauth_states WHERE state = ? AND expires_at >= ? RETURNING user_id, source, code_verifier")
    .bind(state, now)
    .first<{ user_id: string; source: string; code_verifier: string }>();
  return row ? { userId: row.user_id, source: row.source, codeVerifier: row.code_verifier } : null;
}
