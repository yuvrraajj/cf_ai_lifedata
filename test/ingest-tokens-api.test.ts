import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "../src/api/router.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { ev } from "./helpers/events.js";

const OWNER_TOKEN = "owner-test-credential";
const NOW = 2_000_000_000_000;
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  await t.db.prepare("DELETE FROM ingest_tokens").run();
  await t.db.prepare("DELETE FROM events").run();
});

function call(path: string, init: RequestInit & { token?: string | null } = {}, now = NOW) {
  const { token = OWNER_TOKEN, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  return handleApi(new Request(`https://example.test${path}`, { ...rest, headers }), { API_TOKEN: OWNER_TOKEN, DB: t.db }, now) as Promise<Response>;
}

const issue = async () => {
  const res = await call("/v1/ingest-tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "apple_health", label: "Test Shortcut" }) });
  expect(res.status).toBe(201);
  return (await res.json()) as { tokenId: string; token: string; source: string };
};

describe("owner-managed device tokens", () => {
  it("creates a source-scoped token once and stores no plaintext", async () => {
    const issued = await issue();
    expect(issued).toMatchObject({ source: "apple_health" });
    expect(issued.token).toMatch(/^ld_[A-Za-z0-9_-]{43}$/);
    const raw = JSON.stringify(await t.db.prepare("SELECT * FROM ingest_tokens").all());
    expect(raw).not.toContain(issued.token);
    expect((await (await call("/v1/ingest-tokens")).json())).toMatchObject({ tokens: [{ tokenId: issued.tokenId, source: "apple_health", label: "Test Shortcut", revokedAt: null }] });
    expect(JSON.stringify(await (await call("/v1/ingest-tokens")).json())).not.toContain(issued.token);
  });

  it("accepts the device token only for its source and rejects the owner token for ingestion", async () => {
    const issued = await issue();
    const event = { ...ev(1), source: "apple_health", type: "step_count" };
    const body = JSON.stringify({ batchId: "device-batch-1", events: [event] });
    const accepted = await call("/v1/ingest/apple_health", { method: "POST", token: issued.token, headers: { "content-type": "application/json" }, body });
    expect(accepted.status).toBe(200);
    expect((await accepted.json())).toMatchObject({ received: 1, changed: 1 });

    const wrongSource = await call("/v1/ingest/spotify", { method: "POST", token: issued.token, headers: { "content-type": "application/json" }, body: JSON.stringify({ events: [{ ...event, source: "spotify" }] }) });
    expect(wrongSource.status).toBe(401);
    const ownerCredential = await call("/v1/ingest/apple_health", { method: "POST", token: OWNER_TOKEN, headers: { "content-type": "application/json" }, body });
    expect(ownerCredential.status).toBe(401);
  });

  it("revocation immediately prevents further ingestion", async () => {
    const issued = await issue();
    expect((await call(`/v1/ingest-tokens/${issued.tokenId}`, { method: "DELETE" }, NOW + 1)).status).toBe(200);
    expect((await call(`/v1/ingest-tokens/${issued.tokenId}`, { method: "DELETE" }, NOW + 2)).status).toBe(404);
    const event = { ...ev(1), source: "apple_health" };
    const res = await call("/v1/ingest/apple_health", { method: "POST", token: issued.token, headers: { "content-type": "application/json" }, body: JSON.stringify({ events: [event] }) }, NOW + 3);
    expect(res.status).toBe(401);
  });

  it("requires owner auth to create, list or revoke; rejects invalid sources and labels", async () => {
    expect((await call("/v1/ingest-tokens", { method: "GET", token: null })).status).toBe(401);
    expect((await call("/v1/ingest-tokens", { method: "POST", token: null, headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await call("/v1/ingest-tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "spotify" }) })).status).toBe(422);
    expect((await call("/v1/ingest-tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "apple_health", label: "private label\n" }) })).status).toBe(422);
    const issued = await issue();
    expect((await call(`/v1/ingest-tokens/${issued.tokenId}`, { method: "DELETE", token: null })).status).toBe(401);
  });

  it("does not let a device token access other API routes", async () => {
    const issued = await issue();
    expect((await call("/v1/events", { token: issued.token })).status).toBe(401);
    expect((await call("/v1/ingest-tokens", { token: issued.token })).status).toBe(401);
  });
});
