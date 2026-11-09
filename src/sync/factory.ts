import { SpotifyConnector } from "../connectors/spotify.js";
import { ConnectorError } from "../connectors/types.js";
import { keyringFromEnv } from "../core/crypto.js";
import { spotifyConfig, type ConnectEnv } from "../api/connect.js";
import { OWNER_USER_ID } from "../shared.js";
import { spotifyTokenProvider } from "./tokens.js";
import type { SyncDeps } from "./run.js";

/** Sources that have a connector wired to the sync runner. */
export const SYNCABLE_SOURCES = ["spotify"] as const;
export type SyncableSource = (typeof SYNCABLE_SOURCES)[number];

export const isSyncableSource = (s: string): s is SyncableSource => (SYNCABLE_SOURCES as readonly string[]).includes(s);

export interface SyncParams {
  source: SyncableSource;
}

/** Builds the runner dependencies for one source. Throws a permanent `not_configured` if settings are missing. */
export function buildSyncDeps(env: ConnectEnv, source: SyncableSource): SyncDeps {
  const oauth = spotifyConfig(env);
  const keyring = keyringFromEnv(env);
  if (source !== "spotify" || !oauth || !keyring) {
    throw new ConnectorError("source is not configured", false, undefined, "not_configured");
  }
  const getAccessToken = spotifyTokenProvider({ db: env.DB, keyring, oauth, userId: OWNER_USER_ID });
  return {
    db: env.DB,
    userId: OWNER_USER_ID,
    now: Date.now,
    connector: new SpotifyConnector({ getAccessToken }),
  };
}
