import { isAuthorized, unauthorized, type AuthEnv } from "../auth.js";
import { OWNER_USER_ID } from "../shared.js";
import { handleListEvents } from "./events.js";
import { handleHealth } from "./health.js";
import { apiError } from "./http.js";
import { handleIngest } from "./ingest.js";

export type ApiEnv = AuthEnv & { DB: D1Database };

const INGEST = /^\/v1\/ingest\/([a-z_]{1,32})$/;

/** Returns null for paths this router does not own, so the caller can fall through to the agents. */
export async function handleApi(request: Request, env: ApiEnv, now: number = Date.now()): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return handleHealth(request, env);
  if (!pathname.startsWith("/v1/")) return null;

  // Authenticate before routing so unknown paths do not reveal what exists.
  if (!(await isAuthorized(request, env))) return unauthorized();
  // The user id is derived here from the credential, never from the request.
  const userId = OWNER_USER_ID;
  const secret = env.API_TOKEN as string;

  const ingest = INGEST.exec(pathname);
  if (ingest) {
    if (request.method !== "POST") return apiError(405, "method_not_allowed");
    return handleIngest(request, env.DB, userId, ingest[1] as string, now);
  }
  if (pathname === "/v1/events") {
    if (request.method !== "GET") return apiError(405, "method_not_allowed");
    return handleListEvents(request, env.DB, userId, secret, now);
  }
  return apiError(404, "not_found");
}
