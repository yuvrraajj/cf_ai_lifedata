import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConnectorError } from "../src/connectors/types.js";
import type { Keyring } from "../src/core/crypto.js";
import { consumeOAuthState, createOAuthState, deleteTokens, listConnectedSources, loadTokens, saveTokens } from "../src/db/tokens.js";
import { spotifyTokenProvider } from "../src/sync/tokens.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { fakeFetch, jsonResponse } from "./helpers/spotify.js";

const key = (fill: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)));
const ring: Keyring = { current: 1, keys: { 1: key(5) } };
const oauth = { clientId: "client-id", redirectUri: "https://example.test/cb" };
const NOW = 1_800_000_000_000;
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  await t.db.prepare("DELETE FROM provider_tokens").run();
  await t.db.prepare("DELETE FROM oauth_states").run();
});

const stored = (over = {}) => ({ accessToken: "access-1", refreshToken: "refresh-1", accessExpiresAt: NOW + 3_600_000, scope: "user-read-recently-played", authorizedAt: NOW - 1000, ...over });

describe("token store", () => {
  it("round-trips tokens and keeps them out of the database in plaintext", async () => {
    await saveTokens(t.db, "owner", "spotify", stored(), ring, NOW);
    expect(await loadTokens(t.db, "owner", "spotify", ring)).toEqual(stored());
    const raw = JSON.stringify(await t.db.prepare("SELECT * FROM provider_tokens").all());
    expect(raw).not.toContain("access-1");
    expect(raw).not.toContain("refresh-1");
  });

  it("upserts rather than duplicating, and lists connected sources", async () => {
    await saveTokens(t.db, "owner", "spotify", stored(), ring, NOW);
    await saveTokens(t.db, "owner", "spotify", stored({ accessToken: "access-2" }), ring, NOW + 1);
    expect((await loadTokens(t.db, "owner", "spotify", ring))?.accessToken).toBe("access-2");
    expect(await listConnectedSources(t.db, "owner")).toEqual(["spotify"]);
    expect(await listConnectedSources(t.db, "someone-else")).toEqual([]);
  });

  it("returns null when nothing is stored and after deletion", async () => {
    expect(await loadTokens(t.db, "owner", "spotify", ring)).toBeNull();
    await saveTokens(t.db, "owner", "spotify", stored(), ring, NOW);
    await deleteTokens(t.db, "owner", "spotify");
    expect(await loadTokens(t.db, "owner", "spotify", ring)).toBeNull();
  });

  it("refuses to decrypt with the wrong key or after the row is moved to another user", async () => {
    await saveTokens(t.db, "owner", "spotify", stored(), ring, NOW);
    await expect(loadTokens(t.db, "owner", "spotify", { current: 1, keys: { 1: key(6) } })).rejects.toThrow("decrypt_failed");
    await t.db.prepare("UPDATE provider_tokens SET user_id = 'attacker'").run();
    await expect(loadTokens(t.db, "attacker", "spotify", ring)).rejects.toThrow("decrypt_failed");
  });
});

describe("OAuth state", () => {
  it("is single use", async () => {
    await createOAuthState(t.db, "state-1", { userId: "owner", source: "spotify", codeVerifier: "v" }, NOW + 1000);
    expect(await consumeOAuthState(t.db, "state-1", NOW)).toEqual({ userId: "owner", source: "spotify", codeVerifier: "v" });
    expect(await consumeOAuthState(t.db, "state-1", NOW)).toBeNull();
  });

  it("expires, and unknown states are rejected", async () => {
    await createOAuthState(t.db, "old", { userId: "owner", source: "spotify", codeVerifier: "v" }, NOW - 1);
    expect(await consumeOAuthState(t.db, "old", NOW)).toBeNull();
    expect(await consumeOAuthState(t.db, "never-issued", NOW)).toBeNull();
    expect((await t.db.prepare("SELECT COUNT(*) AS n FROM oauth_states").first<{ n: number }>())?.n).toBe(0);
  });
});

describe("spotifyTokenProvider", () => {
  const provider = (f: typeof fetch, now = NOW) => spotifyTokenProvider({ db: t.db, keyring: ring, oauth, userId: "owner", fetch: f, now: () => now });
  const refreshReply = (over = {}) => jsonResponse({ access_token: "access-2", expires_in: 3600, token_type: "Bearer", scope: "user-read-recently-played", ...over });

  it("returns the stored token without a network call while it is valid", async () => {
    await saveTokens(t.db, "owner", "spotify", stored(), ring, NOW);
    const f = fakeFetch([]);
    expect(await provider(f.fn)(false)).toBe("access-1");
    expect(f.calls).toHaveLength(0);
  });

  it("refreshes shortly before expiry, using the PKCE form (client id, no secret)", async () => {
    await saveTokens(t.db, "owner", "spotify", stored({ accessExpiresAt: NOW + 30_000 }), ring, NOW);
    const f = fakeFetch([refreshReply()]);
    expect(await provider(f.fn)(false)).toBe("access-2");
    const body = new URLSearchParams(f.calls[0]?.init?.body as string);
    expect(Object.fromEntries(body)).toEqual({ grant_type: "refresh_token", refresh_token: "refresh-1", client_id: "client-id" });
    expect(JSON.stringify(f.calls[0]?.init?.headers)).not.toMatch(/authorization/i);
  });

  it("keeps the existing refresh token when Spotify does not rotate it, and adopts a new one when it does", async () => {
    await saveTokens(t.db, "owner", "spotify", stored({ accessExpiresAt: NOW - 1 }), ring, NOW);
    await provider(fakeFetch([refreshReply()]).fn)(false);
    expect(await loadTokens(t.db, "owner", "spotify", ring)).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-1", authorizedAt: NOW - 1000 });
    await provider(fakeFetch([refreshReply({ access_token: "access-3", refresh_token: "refresh-2" })]).fn)(true);
    expect(await loadTokens(t.db, "owner", "spotify", ring)).toMatchObject({ accessToken: "access-3", refreshToken: "refresh-2" });
  });

  it("refreshes when forced even if the token looks valid", async () => {
    await saveTokens(t.db, "owner", "spotify", stored(), ring, NOW);
    expect(await provider(fakeFetch([refreshReply()]).fn)(true)).toBe("access-2");
  });

  it("reports invalid_grant as a permanent error", async () => {
    await saveTokens(t.db, "owner", "spotify", stored({ accessExpiresAt: NOW - 1 }), ring, NOW);
    const f = fakeFetch([new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })]);
    await expect(provider(f.fn)(false)).rejects.toMatchObject({ retryable: false, code: "invalid_grant" });
  });

  it("reports a transient token-endpoint failure as retryable", async () => {
    await saveTokens(t.db, "owner", "spotify", stored({ accessExpiresAt: NOW - 1 }), ring, NOW);
    await expect(provider(fakeFetch([new Response("", { status: 503 })]).fn)(false)).rejects.toMatchObject({ retryable: true });
    await expect(provider(fakeFetch([new TypeError("offline")]).fn)(false)).rejects.toMatchObject({ retryable: true, code: "network_error" });
  });

  it("fails permanently when not connected or when stored data cannot be decrypted", async () => {
    await expect(provider(fakeFetch([]).fn)(false)).rejects.toMatchObject({ code: "not_connected", retryable: false });
    await saveTokens(t.db, "owner", "spotify", stored(), { current: 1, keys: { 1: key(9) } }, NOW);
    const err = await provider(fakeFetch([]).fn)(false).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectorError);
    expect(err).toMatchObject({ code: "decrypt_failed", retryable: false });
  });

  it("rejects malformed token responses without storing anything", async () => {
    await saveTokens(t.db, "owner", "spotify", stored({ accessExpiresAt: NOW - 1 }), ring, NOW);
    await expect(provider(fakeFetch([jsonResponse({ nope: true })]).fn)(false)).rejects.toMatchObject({ code: "bad_response" });
    expect((await loadTokens(t.db, "owner", "spotify", ring))?.accessToken).toBe("access-1");
  });
});
