import { toB64Url } from "../core/base64url.js";
import { parseRetryAfter } from "../core/backoff.js";
import { ConnectorError } from "./types.js";

export const SPOTIFY_AUTH_URL = "https://accounts.spotify.com/authorize";
export const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
/** Least privilege: only the recently-played endpoint is used. */
export const SPOTIFY_SCOPE = "user-read-recently-played";

export type FetchFn = typeof fetch;

export interface SpotifyOAuthConfig {
  clientId: string;
  /** Must exactly match a redirect URI registered in the Spotify dashboard (https, or http://127.0.0.1). */
  redirectUri: string;
}

export interface TokenResponse {
  accessToken: string;
  /** Absent when Spotify does not rotate the refresh token; keep using the existing one. */
  refreshToken: string | null;
  expiresIn: number;
  scope: string | null;
}

export function randomUrlSafe(bytes = 32): string {
  return toB64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return toB64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export function buildAuthorizeUrl(cfg: SpotifyOAuthConfig, state: string, challenge: string): string {
  const url = new URL(SPOTIFY_AUTH_URL);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: SPOTIFY_SCOPE,
    state,
    code_challenge_method: "S256",
    code_challenge: challenge,
  }).toString();
  return url.toString();
}

/** Maps HTTP failures to retryable or permanent errors without ever copying a response body into a message. */
export async function failureFromResponse(res: Response, what: string, now: number): Promise<ConnectorError> {
  if (res.status === 429) {
    return new ConnectorError(`${what}: rate limited`, true, parseRetryAfter(res.headers.get("retry-after"), now), "rate_limited");
  }
  if (res.status >= 500) return new ConnectorError(`${what}: provider error`, true, undefined, "provider_error");
  let code = "http_error";
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string" && /^[a-z_]{1,40}$/.test(body.error)) code = body.error;
  } catch {
    // Not JSON; keep the generic code.
  }
  return new ConnectorError(`${what}: request rejected`, false, undefined, code);
}

async function tokenRequest(params: Record<string, string>, f: FetchFn, now: number): Promise<TokenResponse> {
  let res: Response;
  try {
    res = await f(SPOTIFY_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
  } catch {
    throw new ConnectorError("token endpoint unreachable", true, undefined, "network_error");
  }
  if (!res.ok) throw await failureFromResponse(res, "token endpoint", now);
  let body: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    throw new ConnectorError("token endpoint returned invalid JSON", false, undefined, "bad_response");
  }
  if (typeof body.access_token !== "string" || typeof body.expires_in !== "number") {
    throw new ConnectorError("token endpoint response missing fields", false, undefined, "bad_response");
  }
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
    expiresIn: body.expires_in,
    scope: typeof body.scope === "string" ? body.scope : null,
  };
}

export function exchangeCode(
  cfg: SpotifyOAuthConfig,
  code: string,
  codeVerifier: string,
  f: FetchFn,
  now: number,
): Promise<TokenResponse> {
  return tokenRequest(
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      code_verifier: codeVerifier,
    },
    f,
    now,
  );
}

export function refreshAccessToken(
  cfg: SpotifyOAuthConfig,
  refreshToken: string,
  f: FetchFn,
  now: number,
): Promise<TokenResponse> {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: cfg.clientId }, f, now);
}
