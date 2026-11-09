import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../src/api/router.js";
import { validRedirectUri } from "../src/api/connect.js";
import { pkceChallenge } from "../src/connectors/spotify-oauth.js";
import { keyringFromEnv } from "../src/core/crypto.js";
import type { CanonicalEvent } from "../src/core/event.js";
import { countEvents, upsertEvents } from "../src/db/events.js";
import { acquireLease, getSyncState, recordFailure } from "../src/db/sync-state.js";
import { loadTokens } from "../src/db/tokens.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { fakeFetch, jsonResponse } from "./helpers/spotify.js";

const TOKEN = "test-api-token";
const NOW = 1_800_000_000_000;
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
const REDIRECT = "https://app.example.test/v1/connect/spotify/callback";
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  for (const table of ["provider_tokens", "oauth_states", "sync_state", "events"]) await t.db.prepare(`DELETE FROM ${table}`).run();
});

const env = (over: Partial<ApiEnv> = {}): ApiEnv => ({
  API_TOKEN: TOKEN,
  DB: t.db,
  SPOTIFY_CLIENT_ID: "client-id",
  SPOTIFY_REDIRECT_URI: REDIRECT,
  TOKEN_ENC_KEY: KEY,
  ...over,
});

function call(path: string, init: RequestInit & { auth?: boolean } = {}, e: ApiEnv = env(), f?: typeof fetch, now = NOW) {
  const { auth = true, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (auth) headers.set("authorization", `Bearer ${TOKEN}`);
  return handleApi(new Request(`https://app.example.test${path}`, { ...rest, headers }), e, now, f ? { fetch: f } : {}) as Promise<Response>;
}

async function start(e: ApiEnv = env()) {
  const res = await call("/v1/connect/spotify/start", { method: "POST" }, e);
  const body = (await res.json()) as { url: string; expiresAt: number };
  return { res, body, url: new URL(body.url) };
}

const tokenReply = (over = {}) =>
  jsonResponse({ access_token: "access-A", refresh_token: "refresh-A", expires_in: 3600, token_type: "Bearer", scope: "user-read-recently-played", ...over });

describe("start", () => {
  it("requires the bearer token", async () => {
    expect((await call("/v1/connect/spotify/start", { method: "POST", auth: false })).status).toBe(401);
    expect((await call("/v1/connect/spotify/start", { method: "GET" })).status).toBe(405);
  });

  it("reports which settings are missing, by name only", async () => {
    const res = await call("/v1/connect/spotify/start", { method: "POST" }, env({ SPOTIFY_CLIENT_ID: undefined, TOKEN_ENC_KEY: undefined }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured", missing: ["SPOTIFY_CLIENT_ID", "TOKEN_ENC_KEY"] });
  });

  it("rejects a redirect URI Spotify would refuse", async () => {
    for (const bad of ["http://example.test/cb", "http://localhost:5199/cb", "ftp://x/cb", "not a url", "https://x/cb#frag"]) {
      expect((await call("/v1/connect/spotify/start", { method: "POST" }, env({ SPOTIFY_REDIRECT_URI: bad }))).status).toBe(503);
    }
    expect(validRedirectUri("http://127.0.0.1:5199/v1/connect/spotify/callback")).toBe(true);
    expect(validRedirectUri(REDIRECT)).toBe(true);
  });

  it("builds a PKCE authorize URL with least-privilege scope and stores a matching single-use state", async () => {
    const { res, url, body } = await start();
    expect(res.status).toBe(200);
    expect(body.expiresAt).toBe(NOW + 600_000);
    expect(url.origin + url.pathname).toBe("https://accounts.spotify.com/authorize");
    const q = url.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe("client-id");
    expect(q.get("redirect_uri")).toBe(REDIRECT);
    expect(q.get("scope")).toBe("user-read-recently-played");
    expect(q.get("code_challenge_method")).toBe("S256");
    const row = await t.db.prepare("SELECT code_verifier FROM oauth_states WHERE state = ?").bind(q.get("state")).first<{ code_verifier: string }>();
    expect(await pkceChallenge(row!.code_verifier)).toBe(q.get("code_challenge"));
    expect(body.url).not.toContain(row!.code_verifier);
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  it("gives every request a fresh state and verifier", async () => {
    const a = await start();
    const b = await start();
    expect(a.url.searchParams.get("state")).not.toBe(b.url.searchParams.get("state"));
    expect(a.url.searchParams.get("code_challenge")).not.toBe(b.url.searchParams.get("code_challenge"));
  });
});

describe("callback", () => {
  const cb = (state: string, extra = "code=auth-code-1", f?: typeof fetch, now = NOW + 1000) =>
    call(`/v1/connect/spotify/callback?state=${state}&${extra}`, { auth: false }, env(), f, now);

  it("needs no bearer header, exchanges the code with the stored verifier, and saves encrypted tokens", async () => {
    const { url } = await start();
    const state = url.searchParams.get("state")!;
    const verifier = (await t.db.prepare("SELECT code_verifier FROM oauth_states").first<{ code_verifier: string }>())!.code_verifier;
    const f = fakeFetch([tokenReply()]);
    const res = await cb(state, "code=auth-code-1", f.fn);
    expect(res.status).toBe(200);
    const sent = Object.fromEntries(new URLSearchParams(f.calls[0]?.init?.body as string));
    expect(sent).toEqual({ grant_type: "authorization_code", code: "auth-code-1", redirect_uri: REDIRECT, client_id: "client-id", code_verifier: verifier });
    expect(await loadTokens(t.db, "owner", "spotify", keyringFromEnv({ TOKEN_ENC_KEY: KEY })!)).toMatchObject({
      accessToken: "access-A",
      refreshToken: "refresh-A",
      accessExpiresAt: NOW + 1000 + 3_600_000,
      scope: "user-read-recently-played",
    });
    expect(JSON.stringify(await t.db.prepare("SELECT * FROM provider_tokens").all())).not.toContain("refresh-A");
  });

  it("is hardened: no caching, CSP, and no echo of request values or tokens", async () => {
    const { url } = await start();
    const state = url.searchParams.get("state")!;
    const res = await cb(state, "code=auth-code-1", fakeFetch([tokenReply()]).fn);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    for (const secret of [state, "auth-code-1", "access-A", "refresh-A"]) expect(html).not.toContain(secret);
  });

  it("rejects a replayed callback", async () => {
    const { url } = await start();
    const state = url.searchParams.get("state")!;
    expect((await cb(state, "code=c", fakeFetch([tokenReply()]).fn)).status).toBe(200);
    const f = fakeFetch([]);
    expect((await cb(state, "code=c", f.fn)).status).toBe(400);
    expect(f.calls).toHaveLength(0);
  });

  it("rejects unknown, malformed and expired states without calling Spotify", async () => {
    const f = fakeFetch([]);
    expect((await cb("A".repeat(43), "code=c", f.fn)).status).toBe(400);
    expect((await cb("short", "code=c", f.fn)).status).toBe(400);
    expect((await call("/v1/connect/spotify/callback?code=c", { auth: false }, env(), f.fn)).status).toBe(400);
    const { url } = await start();
    expect((await cb(url.searchParams.get("state")!, "code=c", f.fn, NOW + 11 * 60_000)).status).toBe(400);
    expect(f.calls).toHaveLength(0);
  });

  it("consumes the state and saves nothing when the user denies access", async () => {
    const { url } = await start();
    const state = url.searchParams.get("state")!;
    const f = fakeFetch([]);
    expect((await cb(state, "error=access_denied", f.fn)).status).toBe(400);
    expect(f.calls).toHaveLength(0);
    expect(await loadTokens(t.db, "owner", "spotify", keyringFromEnv({ TOKEN_ENC_KEY: KEY })!)).toBeNull();
    expect((await cb(state, "code=c", f.fn)).status).toBe(400);
  });

  it("fails cleanly, saving nothing, when the code exchange is rejected or has no refresh token", async () => {
    for (const reply of [new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }), new Response("", { status: 503 }), tokenReply({ refresh_token: undefined })]) {
      const { url } = await start();
      const res = await cb(url.searchParams.get("state")!, "code=c", fakeFetch([reply]).fn);
      expect(res.status).toBe(502);
      expect(await loadTokens(t.db, "owner", "spotify", keyringFromEnv({ TOKEN_ENC_KEY: KEY })!)).toBeNull();
    }
  });

  it("rejects over-long codes and non-GET methods", async () => {
    const { url } = await start();
    expect((await cb(url.searchParams.get("state")!, `code=${"x".repeat(2000)}`)).status).toBe(400);
    expect((await call("/v1/connect/spotify/callback", { method: "POST", auth: false })).status).toBe(405);
  });

  it("clears a reauth_required flag after reconnecting", async () => {
    await acquireLease(t.db, "owner", "spotify", NOW, 1);
    await recordFailure(t.db, "owner", "spotify", "invalid_grant", NOW);
    expect((await getSyncState(t.db, "owner", "spotify"))?.status).toBe("reauth_required");
    const { url } = await start();
    await cb(url.searchParams.get("state")!, "code=c", fakeFetch([tokenReply()]).fn);
    expect(await getSyncState(t.db, "owner", "spotify")).toMatchObject({ status: "idle", consecutiveFailures: 0, lastError: null });
  });

  it("is not reachable for other /v1 paths without auth", async () => {
    expect((await call("/v1/connect/spotify/other", { auth: false })).status).toBe(401);
    expect((await call("/v1/connect", { auth: false })).status).toBe(401);
  });
});

describe("status and disconnect", () => {
  const connect = async () => {
    const { url } = await start();
    await call(`/v1/connect/spotify/callback?state=${url.searchParams.get("state")}&code=c`, { auth: false }, env(), fakeFetch([tokenReply()]).fn, NOW);
  };
  const ev = (id: string): CanonicalEvent => ({ source: "spotify", type: "track_play", externalId: id, startAt: NOW, endAt: null, value: null, unit: null, payload: {}, schemaVer: 1 });

  it("reports configuration and connection without exposing secrets", async () => {
    let body = (await (await call("/v1/connect")).json()) as { sources: Record<string, unknown>[] };
    expect(body.sources[0]).toMatchObject({ source: "spotify", configured: true, connected: false });
    await connect();
    body = (await (await call("/v1/connect")).json()) as typeof body;
    expect(body.sources[0]).toMatchObject({ connected: true });
    const text = JSON.stringify(body);
    for (const s of ["access-A", "refresh-A", KEY, "client-id"]) expect(text).not.toContain(s);
    const unconfigured = (await (await call("/v1/connect", {}, env({ SPOTIFY_CLIENT_ID: undefined }))).json()) as typeof body;
    expect(unconfigured.sources[0]).toMatchObject({ configured: false });
  });

  it("disconnect removes tokens and sync state but keeps events by default", async () => {
    await connect();
    await upsertEvents(t.db, "owner", [ev("a")], NOW);
    await acquireLease(t.db, "owner", "spotify", NOW, 1);
    const res = await call("/v1/connect/spotify", { method: "DELETE" });
    expect(await res.json()).toEqual({ disconnected: true, purged: false, eventsDeleted: 0 });
    expect(await loadTokens(t.db, "owner", "spotify", keyringFromEnv({ TOKEN_ENC_KEY: KEY })!)).toBeNull();
    expect(await getSyncState(t.db, "owner", "spotify")).toBeNull();
    expect(await countEvents(t.db, "owner")).toBe(1);
  });

  it("purge=true deletes only this user's Spotify events", async () => {
    await upsertEvents(t.db, "owner", [ev("a"), ev("b"), { ...ev("w"), source: "hevy", type: "workout" }], NOW);
    await upsertEvents(t.db, "other-user", [ev("a")], NOW);
    const res = await call("/v1/connect/spotify?purge=true", { method: "DELETE" });
    expect(await res.json()).toEqual({ disconnected: true, purged: true, eventsDeleted: 2 });
    expect(await countEvents(t.db, "owner")).toBe(1);
    expect(await countEvents(t.db, "other-user")).toBe(1);
  });

  it("validates the purge flag and the method, and requires auth", async () => {
    expect((await call("/v1/connect/spotify?purge=yes", { method: "DELETE" })).status).toBe(400);
    expect((await call("/v1/connect/spotify", { method: "GET" })).status).toBe(405);
    expect((await call("/v1/connect/spotify", { method: "DELETE", auth: false })).status).toBe(401);
  });
});
