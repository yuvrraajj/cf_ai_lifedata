import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SpotifyConnector } from "../src/connectors/spotify.js";
import { ConnectorError, type Connector } from "../src/connectors/types.js";
import { countEvents } from "../src/db/events.js";
import { acquireLease, getSyncState, listSyncStates } from "../src/db/sync-state.js";
import { runSync, type SyncDeps } from "../src/sync/run.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { fakeFetch, jsonResponse, play, recentlyPlayed, SPOTIFY_BASE } from "./helpers/spotify.js";

const USER = "owner";
let t: TestDb;
let clock = SPOTIFY_BASE + 30 * 86_400_000;
const sleeps: number[] = [];

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  for (const table of ["events", "sync_state"]) await t.db.prepare(`DELETE FROM ${table}`).run();
  sleeps.length = 0;
  clock = SPOTIFY_BASE + 30 * 86_400_000;
});

function deps(connector: Connector, over: Partial<SyncDeps> = {}): SyncDeps {
  return { db: t.db, connector, userId: USER, now: () => clock, sleep: async (ms) => void sleeps.push(ms), rand: () => 0.5, ...over };
}
const spotify = (f: typeof fetch) => new SpotifyConnector({ getAccessToken: async () => "tok", fetch: f, now: () => clock });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => play(from + i));
const state = async () => (await getSyncState(t.db, USER, "spotify"))!;

describe("a successful sync", () => {
  it("stores events, saves the cursor and records success", async () => {
    const f = fakeFetch([jsonResponse(recentlyPlayed([play(2), play(1), play(0)]))]);
    const res = await runSync(deps(spotify(f.fn)));
    expect(res).toMatchObject({ ok: true, totals: { pages: 1, received: 3, changed: 3, skipped: 0 } });
    expect(await countEvents(t.db, USER)).toBe(3);
    const s = await state();
    expect(s).toMatchObject({ status: "idle", consecutiveFailures: 0, lastSuccessAt: clock, lastError: null, leaseUntil: null });
    expect(s.cursor).toBe(String(SPOTIFY_BASE + 2 * 240_000));
  });

  it("running it again with the same data adds no rows and changes nothing", async () => {
    const items = [play(2), play(1), play(0)];
    await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed(items))]).fn)));
    const again = await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed(items))]).fn)));
    expect(again).toMatchObject({ ok: true, totals: { received: 3, changed: 0 } });
    expect(await countEvents(t.db, USER)).toBe(3);
  });

  it("sends the saved cursor as `after` on the next run", async () => {
    await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed([play(5)]))]).fn)));
    const f = fakeFetch([jsonResponse(recentlyPlayed([]))]);
    await runSync(deps(spotify(f.fn)));
    expect(f.calls[0]?.url.searchParams.get("after")).toBe(String(SPOTIFY_BASE + 5 * 240_000));
  });

  it("an empty response keeps the existing cursor", async () => {
    await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed([play(5)]))]).fn)));
    const before = (await state()).cursor;
    await runSync(deps(spotify(fakeFetch([jsonResponse({ items: [] })]).fn)));
    expect((await state()).cursor).toBe(before);
  });

  it("follows full pages until a short one, committing each page", async () => {
    const f = fakeFetch([
      jsonResponse(recentlyPlayed(range(0, 50), String(SPOTIFY_BASE + 49 * 240_000))),
      jsonResponse(recentlyPlayed(range(50, 60), String(SPOTIFY_BASE + 59 * 240_000))),
    ]);
    const res = await runSync(deps(spotify(f.fn)));
    expect(res).toMatchObject({ ok: true, totals: { pages: 2, received: 60 } });
    expect(f.calls[1]?.url.searchParams.get("after")).toBe(String(SPOTIFY_BASE + 49 * 240_000));
    expect(await countEvents(t.db, USER)).toBe(60);
    expect((await state()).cursor).toBe(String(SPOTIFY_BASE + 59 * 240_000));
  });

  it("skips malformed items without losing the rest of the page", async () => {
    const items = [play(1), { played_at: "garbage", track: { id: "x" } }, { played_at: play(2).played_at, track: { id: null } }, play(3)];
    const res = await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed(items))]).fn)));
    expect(res).toMatchObject({ ok: true, totals: { received: 2, skipped: 2 } });
    expect(await countEvents(t.db, USER)).toBe(2);
  });
});

describe("cursor and commit ordering", () => {
  it("keeps page 1 committed and its cursor when page 2 fails, then resumes from there", async () => {
    const afterFirst = String(SPOTIFY_BASE + 49 * 240_000);
    const f = fakeFetch([
      jsonResponse(recentlyPlayed(range(0, 50), afterFirst)),
      new Response("", { status: 403 }),
    ]);
    const res = await runSync(deps(spotify(f.fn)));
    expect(res).toMatchObject({ ok: false, code: "forbidden", totals: { pages: 1 } });
    expect(await countEvents(t.db, USER)).toBe(50);
    expect((await state()).cursor).toBe(afterFirst);

    const resume = fakeFetch([jsonResponse(recentlyPlayed(range(50, 55), String(SPOTIFY_BASE + 54 * 240_000)))]);
    await runSync(deps(spotify(resume.fn)));
    expect(resume.calls[0]?.url.searchParams.get("after")).toBe(afterFirst);
    expect(await countEvents(t.db, USER)).toBe(55);
  });

  it("does not advance the cursor when the fetch fails", async () => {
    await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed([play(4)]))]).fn)));
    const before = (await state()).cursor;
    await runSync(deps(spotify(fakeFetch([new Response("", { status: 403 })]).fn)));
    expect((await state()).cursor).toBe(before);
  });

  it("re-fetching a page after a crash between commit and cursor save creates no duplicates", async () => {
    const page = recentlyPlayed(range(0, 5));
    await runSync(deps(spotify(fakeFetch([jsonResponse(page)]).fn)));
    await t.db.prepare("UPDATE sync_state SET cursor = NULL WHERE user_id = ?").bind(USER).run();
    const res = await runSync(deps(spotify(fakeFetch([jsonResponse(page)]).fn)));
    expect(res).toMatchObject({ ok: true, totals: { changed: 0 } });
    expect(await countEvents(t.db, USER)).toBe(5);
  });
});

describe("retries and failures", () => {
  it("retries a transient 503 with jittered backoff and then succeeds", async () => {
    const f = fakeFetch([new Response("", { status: 503 }), new Response("", { status: 503 }), jsonResponse(recentlyPlayed([play(1)]))]);
    const res = await runSync(deps(spotify(f.fn)));
    expect(res.ok).toBe(true);
    expect(sleeps).toEqual([500, 1000]);
    expect(await countEvents(t.db, USER)).toBe(1);
  });

  it("waits exactly Retry-After on a 429", async () => {
    const f = fakeFetch([new Response("", { status: 429, headers: { "retry-after": "9" } }), jsonResponse(recentlyPlayed([play(1)]))]);
    await runSync(deps(spotify(f.fn)));
    expect(sleeps).toEqual([9000]);
  });

  it("marks reauth_required on a permanent auth failure and stops retrying", async () => {
    const f = fakeFetch([new Response("", { status: 401 }), new Response("", { status: 401 })]);
    const res = await runSync(deps(spotify(f.fn)));
    expect(res).toMatchObject({ ok: false, code: "unauthorized" });
    expect(await state()).toMatchObject({ status: "reauth_required", lastError: "unauthorized", consecutiveFailures: 1, leaseUntil: null });
    expect(sleeps).toEqual([]);
  });

  it("becomes `failing` after three consecutive failed runs and recovers on success", async () => {
    const down = () => spotify(fakeFetch([503, 503, 503, 503].map((s) => new Response("", { status: s }))).fn);
    for (const expected of ["idle", "idle", "failing"]) {
      await runSync(deps(down()));
      expect((await state()).status).toBe(expected);
    }
    expect((await state()).consecutiveFailures).toBe(3);
    await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed([play(1)]))]).fn)));
    expect(await state()).toMatchObject({ status: "idle", consecutiveFailures: 0, lastError: null });
  });

  it("stores only a short error code, never provider text", async () => {
    const secret = "leaky-provider-body-123";
    const f = fakeFetch([new Response(JSON.stringify({ error: secret }), { status: 400 })]);
    await runSync(deps(spotify(f.fn)));
    const row = await t.db.prepare("SELECT last_error FROM sync_state").first<{ last_error: string }>();
    expect(row?.last_error).toMatch(/^[a-z_]{1,40}$/);
    expect(JSON.stringify(await listSyncStates(t.db, USER))).not.toContain(secret);
  });

  it("records an unexpected non-connector error as `unknown`", async () => {
    const broken: Connector = {
      source: "spotify",
      backfill: () => Promise.reject(new Error("secret internal detail")),
      incrementalSync: () => Promise.reject(new Error("secret internal detail")),
      normalize: () => [],
    };
    const res = await runSync(deps(broken));
    expect(res).toMatchObject({ ok: false, code: "unknown" });
    expect(JSON.stringify(await listSyncStates(t.db, USER))).not.toContain("secret internal detail");
  });
});

describe("leases", () => {
  it("skips the run when another run holds an unexpired lease, without touching state", async () => {
    expect(await acquireLease(t.db, USER, "spotify", clock, 60_000)).toBe(true);
    const f = fakeFetch([]);
    expect(await runSync(deps(spotify(f.fn)))).toEqual({ ok: true, skippedLease: true });
    expect(f.calls).toHaveLength(0);
  });

  it("allows only one of two simultaneous acquisitions", async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => acquireLease(t.db, USER, "spotify", clock, 60_000)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("takes over an expired lease and releases it afterwards", async () => {
    await acquireLease(t.db, USER, "spotify", clock - 120_000, 60_000);
    const res = await runSync(deps(spotify(fakeFetch([jsonResponse(recentlyPlayed([play(1)]))]).fn)));
    expect(res.ok).toBe(true);
    expect((await state()).leaseUntil).toBeNull();
  });

  it("releases the lease when a run fails", async () => {
    await runSync(deps(spotify(fakeFetch([new Response("", { status: 403 })]).fn)));
    expect((await state()).leaseUntil).toBeNull();
    expect(await acquireLease(t.db, USER, "spotify", clock, 60_000)).toBe(true);
  });
});

describe("ConnectorError plumbing", () => {
  it("defaults the code for a connector error with none", async () => {
    const c: Connector = {
      source: "spotify",
      backfill: () => Promise.reject(new ConnectorError("x", false)),
      incrementalSync: () => Promise.reject(new ConnectorError("x", false)),
      normalize: () => [],
    };
    expect(await runSync(deps(c))).toMatchObject({ ok: false, code: "provider_error" });
  });
});
