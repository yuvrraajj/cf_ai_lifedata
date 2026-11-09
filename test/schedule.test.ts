import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../src/api/router.js";
import { acquireLease, recordFailure } from "../src/db/sync-state.js";
import { saveTokens } from "../src/db/tokens.js";
import { startScheduledSyncs, type SyncWorkflowBinding } from "../src/sync/schedule.js";
import { createTestDb, type TestDb } from "./helpers/db.js";

const TOKEN = "test-api-token";
const NOW = 1_800_000_000_000;
const ring = { current: 1, keys: { 1: btoa(String.fromCharCode(...new Uint8Array(32).fill(4))) } };
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  for (const table of ["provider_tokens", "sync_state"]) await t.db.prepare(`DELETE FROM ${table}`).run();
});

const connect = (source: string, user = "owner") =>
  saveTokens(t.db, user, source, { accessToken: "a", refreshToken: "r", accessExpiresAt: NOW, scope: null, authorizedAt: NOW }, ring, NOW);

function fakeWorkflow(existing: string[] = [], failWith?: Error) {
  const created: { id: string; params: unknown }[] = [];
  const binding: SyncWorkflowBinding = {
    async create(o) {
      if (failWith) throw failWith;
      if (existing.includes(o.id) || created.some((c) => c.id === o.id)) throw new Error("instance.already_exists");
      created.push(o);
      return { id: o.id };
    },
  };
  return { binding, created };
}

describe("startScheduledSyncs", () => {
  it("starts nothing when nothing is connected", async () => {
    const w = fakeWorkflow();
    expect(await startScheduledSyncs(t.db, w.binding, NOW)).toEqual({ started: [], duplicates: [], failed: [] });
    expect(w.created).toEqual([]);
  });

  it("starts one instance per connected, syncable source, with a slot-derived id", async () => {
    await connect("spotify");
    await connect("hevy"); // connected but no connector wired yet
    const w = fakeWorkflow();
    const r = await startScheduledSyncs(t.db, w.binding, NOW);
    expect(r.started).toEqual([`spotify-${NOW}`]);
    expect(w.created).toEqual([{ id: `spotify-${NOW}`, params: { source: "spotify" } }]);
  });

  it("ignores other users' connections", async () => {
    await connect("spotify", "someone-else");
    const w = fakeWorkflow();
    expect((await startScheduledSyncs(t.db, w.binding, NOW)).started).toEqual([]);
  });

  it("treats a repeated trigger for the same slot as a duplicate, not a failure", async () => {
    await connect("spotify");
    const w = fakeWorkflow();
    await startScheduledSyncs(t.db, w.binding, NOW);
    const again = await startScheduledSyncs(t.db, w.binding, NOW);
    expect(again).toEqual({ started: [], duplicates: [`spotify-${NOW}`], failed: [] });
    expect(w.created).toHaveLength(1);
  });

  it("reports other errors as failed by id only, and keeps going", async () => {
    await connect("spotify");
    const r = await startScheduledSyncs(t.db, fakeWorkflow([], new Error("secret platform detail")).binding, NOW);
    expect(r).toEqual({ started: [], duplicates: [], failed: [`spotify-${NOW}`] });
    expect(JSON.stringify(r)).not.toContain("secret");
  });

  it("different cron slots get different ids", async () => {
    await connect("spotify");
    const w = fakeWorkflow();
    await startScheduledSyncs(t.db, w.binding, NOW);
    await startScheduledSyncs(t.db, w.binding, NOW + 1_800_000);
    expect(w.created.map((c) => c.id)).toEqual([`spotify-${NOW}`, `spotify-${NOW + 1_800_000}`]);
  });
});

describe("sync API", () => {
  const env = (sync?: SyncWorkflowBinding): ApiEnv => ({ API_TOKEN: TOKEN, DB: t.db, ...(sync ? { SYNC: sync } : {}) });
  const call = (path: string, init: RequestInit & { auth?: boolean } = {}, e: ApiEnv = env()) => {
    const { auth = true, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (auth) headers.set("authorization", `Bearer ${TOKEN}`);
    return handleApi(new Request(`https://app.example.test${path}`, { ...rest, headers }), e, NOW) as Promise<Response>;
  };

  it("requires auth and the right methods", async () => {
    expect((await call("/v1/sync", { auth: false })).status).toBe(401);
    expect((await call("/v1/sync/spotify", { method: "POST", auth: false })).status).toBe(401);
    expect((await call("/v1/sync", { method: "POST" })).status).toBe(405);
    expect((await call("/v1/sync/spotify", { method: "GET" })).status).toBe(405);
  });

  it("lists only connected sources with their state", async () => {
    expect(await (await call("/v1/sync")).json()).toEqual({ now: NOW, sources: [] });
    await connect("spotify");
    await acquireLease(t.db, "owner", "spotify", NOW - 10, 1);
    await recordFailure(t.db, "owner", "spotify", "rate_limited", NOW - 5);
    expect(await (await call("/v1/sync")).json()).toEqual({
      now: NOW,
      sources: [{ source: "spotify", status: "idle", lastSuccessAt: null, lastError: "rate_limited", lastErrorAt: NOW - 5, consecutiveFailures: 1, running: false }],
    });
  });

  it("shows a held lease as running", async () => {
    await connect("spotify");
    await acquireLease(t.db, "owner", "spotify", NOW, 60_000);
    const body = (await (await call("/v1/sync")).json()) as { sources: { running: boolean }[] };
    expect(body.sources[0]?.running).toBe(true);
  });

  it("starts a sync and returns 202 with the instance id", async () => {
    await connect("spotify");
    const w = fakeWorkflow();
    const res = await call("/v1/sync/spotify", { method: "POST" }, env(w.binding));
    expect(res.status).toBe(202);
    const body = (await res.json()) as { started: boolean; instanceId: string };
    expect(body.started).toBe(true);
    expect(body.instanceId).toMatch(/^spotify-manual-[0-9a-f-]{36}$/);
    expect(w.created[0]?.params).toEqual({ source: "spotify" });
  });

  it("rejects unknown sources, unconnected sources, a missing binding and workflow failures", async () => {
    const w = fakeWorkflow();
    expect((await call("/v1/sync/nope", { method: "POST" }, env(w.binding))).status).toBe(404);
    expect((await call("/v1/sync/spotify", { method: "POST" }, env(w.binding))).status).toBe(409);
    await connect("spotify");
    expect((await call("/v1/sync/spotify", { method: "POST" }, env())).status).toBe(503);
    const res = await call("/v1/sync/spotify", { method: "POST" }, env(fakeWorkflow([], new Error("platform secret")).binding));
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    expect(w.created).toEqual([]);
  });
});
