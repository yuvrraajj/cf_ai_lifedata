import { OWNER_AGENT_NAME } from "./shared.js";

export interface AuthEnv {
  /** Owner credential; unset means every request is rejected. */
  API_TOKEN?: string;
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** Compares digests so the comparison time does not depend on where the inputs differ. */
export async function tokenMatches(provided: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(provided), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Bearer header first. The `token` query parameter is opt-in because it can leak into logs; only WebSocket upgrades need it. */
export function extractToken(request: Request, allowQuery = false): string | null {
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "");
  if (match?.[1] !== undefined) return match[1];
  return allowQuery ? new URL(request.url).searchParams.get("token") : null;
}

export async function isAuthorized(request: Request, env: AuthEnv, allowQuery = false): Promise<boolean> {
  if (!env.API_TOKEN) return false;
  const token = extractToken(request, allowQuery);
  return token !== null && token.length > 0 && (await tokenMatches(token, env.API_TOKEN));
}

export function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": "Bearer" },
  });
}

/** Routing hook: returns a Response to reject, nothing to forward. */
export async function authorizeAgentRoute(
  request: Request,
  route: { name: string },
  env: AuthEnv,
): Promise<Response | undefined> {
  if (!(await isAuthorized(request, env, true))) return unauthorized();
  if (route.name !== OWNER_AGENT_NAME) return new Response("Forbidden", { status: 403 });
  return undefined;
}
