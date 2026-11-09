import { isAuthorized, unauthorized, type AuthEnv } from "../auth.js";

export type HealthEnv = AuthEnv;

export async function handleHealth(request: Request, env: HealthEnv): Promise<Response> {
  if (!(await isAuthorized(request, env))) return unauthorized();
  return new Response(JSON.stringify({ status: "ok" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
