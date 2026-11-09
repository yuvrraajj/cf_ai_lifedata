import {
  buildAuthorizeUrl,
  exchangeCode,
  pkceChallenge,
  randomUrlSafe,
  type FetchFn,
  type SpotifyOAuthConfig,
} from "../connectors/spotify-oauth.js";
import { keyringFromEnv } from "../core/crypto.js";
import { listSyncStates, markReconnected } from "../db/sync-state.js";
import { consumeOAuthState, createOAuthState, listConnectedSources, saveTokens } from "../db/tokens.js";
import { apiError, json } from "./http.js";

export interface ConnectEnv {
  DB: D1Database;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_REDIRECT_URI?: string;
  TOKEN_ENC_KEY?: string;
}

export const STATE_TTL_MS = 10 * 60_000;
const STATE_SHAPE = /^[A-Za-z0-9_-]{20,128}$/;
const MAX_CODE_LENGTH = 1024;

/** Spotify only accepts https redirects, or http on the loopback IP literal. */
export function validRedirectUri(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.hash) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/** Names of missing or invalid settings; never their values. */
export function spotifyConfigProblems(env: ConnectEnv): string[] {
  const problems: string[] = [];
  if (!env.SPOTIFY_CLIENT_ID) problems.push("SPOTIFY_CLIENT_ID");
  if (!env.SPOTIFY_REDIRECT_URI || !validRedirectUri(env.SPOTIFY_REDIRECT_URI)) problems.push("SPOTIFY_REDIRECT_URI");
  if (!keyringFromEnv(env)) problems.push("TOKEN_ENC_KEY");
  return problems;
}

export function spotifyConfig(env: ConnectEnv): SpotifyOAuthConfig | null {
  return spotifyConfigProblems(env).length === 0
    ? { clientId: env.SPOTIFY_CLIENT_ID as string, redirectUri: env.SPOTIFY_REDIRECT_URI as string }
    : null;
}

/** POST /v1/connect/spotify/start (bearer-authenticated). */
export async function handleSpotifyStart(env: ConnectEnv, userId: string, now: number): Promise<Response> {
  const cfg = spotifyConfig(env);
  if (!cfg) return apiError(503, "not_configured", { missing: spotifyConfigProblems(env) });
  const state = randomUrlSafe(32);
  const verifier = randomUrlSafe(64);
  const expiresAt = now + STATE_TTL_MS;
  await createOAuthState(env.DB, state, { userId, source: "spotify", codeVerifier: verifier }, expiresAt);
  return json(200, { url: buildAuthorizeUrl(cfg, state, await pkceChallenge(verifier)), expiresAt });
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  "x-content-type-options": "nosniff",
};

function page(status: number, title: string, message: string): Response {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem}</style><h1>${title}</h1><p>${message}</p>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

/**
 * GET /v1/connect/spotify/callback. Spotify redirects the browser here, so there is no bearer header;
 * the single-use `state` created by the authenticated start call is the credential.
 * The page never echoes request values or provider details.
 */
export async function handleSpotifyCallback(
  request: Request,
  env: ConnectEnv,
  now: number,
  f: FetchFn = fetch,
): Promise<Response> {
  if (request.method !== "GET") return apiError(405, "method_not_allowed");
  const cfg = spotifyConfig(env);
  const keyring = keyringFromEnv(env);
  if (!cfg || !keyring) return page(503, "Not configured", "This server is missing its Spotify settings.");

  const params = new URL(request.url).searchParams;
  const state = params.get("state");
  if (!state || !STATE_SHAPE.test(state)) return page(400, "Link not valid", "Start the connection again from the app.");
  const pending = await consumeOAuthState(env.DB, state, now);
  if (!pending || pending.source !== "spotify") return page(400, "Link expired", "Start the connection again from the app.");

  if (params.has("error")) return page(400, "Not connected", "Spotify access was not granted. Nothing was saved.");
  const code = params.get("code");
  if (!code || code.length > MAX_CODE_LENGTH) return page(400, "Link not valid", "Start the connection again from the app.");

  try {
    const tokens = await exchangeCode(cfg, code, pending.codeVerifier, f, now);
    if (!tokens.refreshToken) throw new Error("no_refresh_token");
    await saveTokens(
      env.DB,
      pending.userId,
      "spotify",
      {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessExpiresAt: now + tokens.expiresIn * 1000,
        scope: tokens.scope,
        authorizedAt: now,
      },
      keyring,
      now,
    );
    await markReconnected(env.DB, pending.userId, "spotify");
  } catch {
    return page(502, "Connection failed", "Spotify did not complete the connection. Start again from the app.");
  }
  return page(200, "Spotify connected", "You can close this tab. Syncing will start automatically.");
}

/** GET /v1/connect: which sources are configured/connected and how their last sync went. */
export async function handleConnectStatus(env: ConnectEnv, userId: string): Promise<Response> {
  const [connected, states] = await Promise.all([listConnectedSources(env.DB, userId), listSyncStates(env.DB, userId)]);
  const sync = states.find((s) => s.source === "spotify");
  return json(200, {
    sources: [
      {
        source: "spotify",
        configured: spotifyConfigProblems(env).length === 0,
        connected: connected.includes("spotify"),
        status: sync?.status ?? null,
        lastSuccessAt: sync?.lastSuccessAt ?? null,
        lastError: sync?.lastError ?? null,
        consecutiveFailures: sync?.consecutiveFailures ?? 0,
      },
    ],
  });
}

/**
 * DELETE /v1/connect/spotify[?purge=true]. Always removes the stored tokens and sync state.
 * `purge=true` also deletes every stored Spotify event. Spotify has no token-revocation endpoint;
 * the grant itself is removed at spotify.com/account/apps.
 */
export async function handleSpotifyDisconnect(request: Request, env: ConnectEnv, userId: string): Promise<Response> {
  const purgeParam = new URL(request.url).searchParams.get("purge");
  if (purgeParam !== null && purgeParam !== "true" && purgeParam !== "false") return apiError(400, "invalid_purge");
  const purge = purgeParam === "true";
  const statements = [
    env.DB.prepare("DELETE FROM provider_tokens WHERE user_id = ? AND source = 'spotify'").bind(userId),
    env.DB.prepare("DELETE FROM sync_state WHERE user_id = ? AND source = 'spotify'").bind(userId),
    env.DB.prepare("DELETE FROM oauth_states WHERE user_id = ? AND source = 'spotify'").bind(userId),
  ];
  if (purge) statements.push(env.DB.prepare("DELETE FROM events WHERE user_id = ? AND source = 'spotify'").bind(userId));
  const results = await env.DB.batch(statements);
  return json(200, { disconnected: true, purged: purge, eventsDeleted: purge ? (results[3]?.meta.changes ?? 0) : 0 });
}
