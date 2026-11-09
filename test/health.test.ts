import { describe, expect, it } from "vitest";
import { handleHealth } from "../src/api/health.js";
import {
  authorizeAgentRoute,
  extractToken,
  tokenMatches
} from "../src/auth.js";

const env = { API_TOKEN: "synthetic-test-token" };
const req = (auth?: string, url = "https://example.test/health") =>
  new Request(url, auth ? { headers: { authorization: auth } } : {});

describe("GET /health", () => {
  it("rejects a missing credential", async () => {
    expect((await handleHealth(req(), env)).status).toBe(401);
  });

  it("rejects a wrong credential", async () => {
    expect((await handleHealth(req("Bearer nope"), env)).status).toBe(401);
  });

  it("rejects non-bearer schemes", async () => {
    expect((await handleHealth(req("Basic synthetic-test-token"), env)).status).toBe(401);
  });

  it("fails closed when no token is configured", async () => {
    expect((await handleHealth(req("Bearer anything"), {})).status).toBe(401);
    expect((await handleHealth(req("Bearer "), { API_TOKEN: "" })).status).toBe(401);
  });

  it("returns ok with a valid credential and no data", async () => {
    const res = await handleHealth(req("Bearer synthetic-test-token"), env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});

describe("tokenMatches", () => {
  it("matches only identical tokens", async () => {
    expect(await tokenMatches("abc", "abc")).toBe(true);
    expect(await tokenMatches("abc", "abd")).toBe(false);
    expect(await tokenMatches("abc", "abcd")).toBe(false);
  });
});

describe("extractToken", () => {
  it("prefers the bearer header over the query parameter", () => {
    const r = req("Bearer from-header", "https://example.test/agents/x/owner?token=from-query");
    expect(extractToken(r, true)).toBe("from-header");
  });

  it("uses the query parameter only when explicitly allowed", () => {
    const r = req(undefined, "https://example.test/a?token=q");
    expect(extractToken(r, true)).toBe("q");
    expect(extractToken(r)).toBeNull();
  });

  it("returns null when absent", () => {
    expect(extractToken(req(), true)).toBeNull();
  });
});

describe("authorizeAgentRoute", () => {
  const url = "https://example.test/agents/chat-agent/owner?token=synthetic-test-token";

  it("forwards the owner with a valid token", async () => {
    expect(await authorizeAgentRoute(req(undefined, url), { name: "owner" }, env)).toBeUndefined();
  });

  it("rejects a missing or wrong token with 401", async () => {
    const none = await authorizeAgentRoute(req(undefined, "https://example.test/a"), { name: "owner" }, env);
    const bad = await authorizeAgentRoute(req(undefined, "https://example.test/a?token=nope"), { name: "owner" }, env);
    expect(none?.status).toBe(401);
    expect(bad?.status).toBe(401);
  });

  it("rejects any agent name other than the owner with 403", async () => {
    const res = await authorizeAgentRoute(req(undefined, url), { name: "someone-else" }, env);
    expect(res?.status).toBe(403);
  });

  it("fails closed when no token is configured", async () => {
    const res = await authorizeAgentRoute(req(undefined, url), { name: "owner" }, {});
    expect(res?.status).toBe(401);
  });
});
