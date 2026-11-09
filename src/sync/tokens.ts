import { refreshAccessToken, type FetchFn, type SpotifyOAuthConfig } from "../connectors/spotify-oauth.js";
import { ConnectorError } from "../connectors/types.js";
import type { Keyring } from "../core/crypto.js";
import { loadTokens, saveTokens } from "../db/tokens.js";

/** Refresh slightly early so a token does not expire mid-request. */
const SKEW_MS = 60_000;

export interface TokenDeps {
  db: D1Database;
  keyring: Keyring;
  oauth: SpotifyOAuthConfig;
  userId: string;
  fetch?: FetchFn;
  now?: () => number;
}

/** Returns a `getAccessToken` for the connector: refreshes when due or when forced, keeps the old refresh token if none is rotated. */
export function spotifyTokenProvider(deps: TokenDeps): (force: boolean) => Promise<string> {
  const now = deps.now ?? Date.now;
  const f = deps.fetch ?? fetch;
  return async (force) => {
    let stored;
    try {
      stored = await loadTokens(deps.db, deps.userId, "spotify", deps.keyring);
    } catch {
      throw new ConnectorError("stored credentials could not be decrypted", false, undefined, "decrypt_failed");
    }
    if (!stored) throw new ConnectorError("spotify is not connected", false, undefined, "not_connected");
    if (!force && stored.accessExpiresAt - SKEW_MS > now()) return stored.accessToken;

    const fresh = await refreshAccessToken(deps.oauth, stored.refreshToken, f, now());
    await saveTokens(
      deps.db,
      deps.userId,
      "spotify",
      {
        accessToken: fresh.accessToken,
        refreshToken: fresh.refreshToken ?? stored.refreshToken,
        accessExpiresAt: now() + fresh.expiresIn * 1000,
        scope: fresh.scope ?? stored.scope,
        authorizedAt: stored.authorizedAt,
      },
      deps.keyring,
      now(),
    );
    return fresh.accessToken;
  };
}
