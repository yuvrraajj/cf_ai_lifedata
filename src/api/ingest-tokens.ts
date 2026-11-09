import { toB64Url } from "../core/base64url.js";
import { createIngestToken, listIngestTokens, revokeIngestToken } from "../db/ingest-tokens.js";
import { apiError, json, readLimitedText } from "./http.js";

export interface IngestTokenEnv {
  DB: D1Database;
}

const LABEL = /^[A-Za-z0-9 _.-]{1,48}$/;
const TOKEN_ID = /^[A-Za-z0-9_-]{20,64}$/;

function randomBytes(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  crypto.getRandomValues(bytes);
  return bytes;
}

export async function handleCreateIngestToken(request: Request, env: IngestTokenEnv, userId: string, now: number): Promise<Response> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return apiError(415, "content_type_must_be_json");
  }
  const text = await readLimitedText(request, 2048);
  if (text === null) return apiError(413, "body_too_large");

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return apiError(400, "invalid_json");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return apiError(422, "validation_failed");
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((k) => k !== "source" && k !== "label")) return apiError(422, "validation_failed");
  if (input.source !== "apple_health") return apiError(422, "invalid_source");
  const label = input.label === undefined ? "Apple Health Shortcut" : input.label;
  if (typeof label !== "string" || !LABEL.test(label)) return apiError(422, "invalid_label");

  const source = "apple_health" as const;
  const tokenId = toB64Url(randomBytes(18));
  const token = `ld_${toB64Url(randomBytes(32))}`;
  await createIngestToken(env.DB, userId, tokenId, source, token, label, now);
  return json(201, { tokenId, source, label, token, createdAt: now });
}

export async function handleListIngestTokens(env: IngestTokenEnv, userId: string): Promise<Response> {
  return json(200, { tokens: await listIngestTokens(env.DB, userId) });
}

export async function handleRevokeIngestToken(env: IngestTokenEnv, userId: string, tokenId: string, now: number): Promise<Response> {
  if (!TOKEN_ID.test(tokenId)) return apiError(404, "not_found");
  if (!(await revokeIngestToken(env.DB, userId, tokenId, now))) return apiError(404, "not_found");
  return json(200, { revoked: true, tokenId });
}
