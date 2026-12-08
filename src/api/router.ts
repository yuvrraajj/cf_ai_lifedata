import { extractToken, isAuthorized, unauthorized, type AuthEnv } from "../auth.js";
import type { FetchFn } from "../connectors/spotify-oauth.js";
import { authenticateIngestToken } from "../db/ingest-tokens.js";
import { OWNER_USER_ID } from "../shared.js";
import { handleAppleHealthIngest } from "./apple-health-ingest.js";
import {
  handleConnectStatus,
  handleSpotifyCallback,
  handleSpotifyDisconnect,
  handleSpotifyStart,
  type ConnectEnv,
} from "./connect.js";
import { handleDailyMetric, handleInsights, handleMetricList, handleMusicSummary, handleOverview } from "./dashboard.js";
import { handleListEvents } from "./events.js";
import { handleHealth } from "./health.js";
import { apiError } from "./http.js";
import { handleIngest } from "./ingest.js";
import { handleCreateIngestToken, handleListIngestTokens, handleRevokeIngestToken } from "./ingest-tokens.js";
import { handleSyncNow, handleSyncStatus, type SyncApiEnv } from "./sync.js";

export type ApiEnv = AuthEnv & ConnectEnv & Partial<Pick<SyncApiEnv, "SYNC">>;

export interface ApiDeps {
  fetch?: FetchFn;
}

const INGEST = /^\/v1\/ingest\/([a-z_]{1,32})$/;
const INGEST_TOKEN = /^\/v1\/ingest-tokens\/([A-Za-z0-9_-]{1,64})$/;
const SYNC_NOW = /^\/v1\/sync\/([a-z_]{1,32})$/;
const CALLBACK = "/v1/connect/spotify/callback";

/** Returns null for paths this router does not own, so the caller can fall through to the agents. */
export async function handleApi(
  request: Request,
  env: ApiEnv,
  now: number = Date.now(),
  deps: ApiDeps = {},
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return handleHealth(request, env);
  if (!pathname.startsWith("/v1/")) return null;

  // The only unauthenticated /v1 route: a browser redirect from Spotify cannot send a bearer header,
  // so it is authenticated by the single-use state issued to an authenticated /start call.
  if (pathname === CALLBACK) return handleSpotifyCallback(request, env, now, deps.fetch);

  const ingest = INGEST.exec(pathname);
  if (ingest) {
    if (request.method !== "POST") {
      if (!(await isAuthorized(request, env))) return unauthorized();
      return apiError(405, "method_not_allowed");
    }
    const token = extractToken(request);
    if (!token) return unauthorized();
    const userId = await authenticateIngestToken(env.DB, token, ingest[1] as string, now);
    if (!userId) return unauthorized();
    if (ingest[1] === "apple_health") {
      return handleAppleHealthIngest(request, { db: env.DB, userId, now });
    }
    return handleIngest(request, env.DB, userId, ingest[1] as string, now);
  }

  // Authenticate before routing so unknown paths do not reveal what exists.
  if (!(await isAuthorized(request, env))) return unauthorized();
  // The user id is derived here from the credential, never from the request.
  const userId = OWNER_USER_ID;
  const secret = env.API_TOKEN as string;

  const syncNow = SYNC_NOW.exec(pathname);
  if (syncNow) {
    if (request.method !== "POST") return apiError(405, "method_not_allowed");
    return handleSyncNow(env, userId, syncNow[1] as string);
  }
  switch (pathname) {
    case "/v1/sync":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleSyncStatus(env, userId, now);
    case "/v1/events":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleListEvents(request, env.DB, userId, secret, now);
    case "/v1/dashboard/overview":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleOverview(env.DB, userId, now);
    case "/v1/metrics":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleMetricList(env.DB, userId);
    case "/v1/metrics/daily":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleDailyMetric(request, env.DB, userId);
    case "/v1/music/summary":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleMusicSummary(request, env.DB, userId);
    case "/v1/insights":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleInsights(request, env.DB, userId);
    case "/v1/connect":
      if (request.method !== "GET") return apiError(405, "method_not_allowed");
      return handleConnectStatus(env, userId);
    case "/v1/connect/spotify/start":
      if (request.method !== "POST") return apiError(405, "method_not_allowed");
      return handleSpotifyStart(env, userId, now);
    case "/v1/connect/spotify":
      if (request.method !== "DELETE") return apiError(405, "method_not_allowed");
      return handleSpotifyDisconnect(request, env, userId);
    case "/v1/ingest-tokens":
      if (request.method === "GET") return handleListIngestTokens(env, userId);
      if (request.method === "POST") return handleCreateIngestToken(request, env, userId, now);
      return apiError(405, "method_not_allowed");
    default:
      {
        const tokenMatch = INGEST_TOKEN.exec(pathname);
        if (tokenMatch) {
          if (request.method !== "DELETE") return apiError(405, "method_not_allowed");
          return handleRevokeIngestToken(env, userId, tokenMatch[1] as string, now);
        }
      }
      return apiError(404, "not_found");
  }
}
