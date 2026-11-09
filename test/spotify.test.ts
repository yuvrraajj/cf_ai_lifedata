import { describe, expect, it, vi } from "vitest";
import { SpotifyConnector } from "../src/connectors/spotify.js";
import { validateEvent } from "../src/core/event.js";
import { ConnectorError } from "../src/connectors/types.js";
import { fakeFetch, jsonResponse, play, recentlyPlayed, SPOTIFY_BASE } from "./helpers/spotify.js";

const ctx = { userId: "owner" };
const NOW = SPOTIFY_BASE + 10 * 86_400_000;

function connector(f: typeof fetch, tokens: (force: boolean) => Promise<string> = async () => "access-token") {
  return new SpotifyConnector({ getAccessToken: tokens, fetch: f, now: () => NOW });
}
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as ConnectorError);

describe("normalize", () => {
  const c = connector(fakeFetch([]).fn);

  it("maps a play to a canonical track_play event with ids and minimal metadata", () => {
    const [e] = c.normalize(play(1));
    expect(e).toEqual({
      source: "spotify",
      type: "track_play",
      externalId: `${new Date(SPOTIFY_BASE + 240_000).toISOString()}:track1`,
      startAt: SPOTIFY_BASE + 240_000,
      endAt: null,
      value: 180.001,
      unit: "s",
      payload: {
        trackId: "track1",
        trackName: "Synthetic Track 1",
        artistIds: ["artist1"],
        artistNames: ["Synthetic Artist 1"],
        albumId: "album1",
        durationMs: 180_001,
        contextType: "playlist",
      },
      schemaVer: 1,
    });
  });

  it("does not keep cover-art URLs or other fields it does not need", () => {
    const json = JSON.stringify(c.normalize(play(1)));
    expect(json).not.toContain("example.invalid");
    expect(json).not.toContain("images");
  });

  it("produces valid canonical events", () => {
    for (let i = 0; i < 20; i++) for (const e of c.normalize(play(i))) expect(validateEvent(e)).toEqual([]);
  });

  it("is pure and deterministic", () => {
    expect(c.normalize(play(3))).toEqual(c.normalize(play(3)));
  });

  it("skips items it cannot key: local files, missing ids, bad timestamps, wrong shapes", () => {
    expect(c.normalize({ played_at: play(1).played_at, track: { id: null, name: "Local File" } })).toEqual([]);
    expect(c.normalize({ played_at: play(1).played_at, track: { id: "" } })).toEqual([]);
    expect(c.normalize({ played_at: "not a date", track: { id: "t" } })).toEqual([]);
    expect(c.normalize({ played_at: play(1).played_at })).toEqual([]);
    expect(c.normalize({})).toEqual([]);
  });

  it("tolerates missing optional fields and clips very long names", () => {
    const [e] = c.normalize({ played_at: play(1).played_at, track: { id: "t1", name: "x".repeat(500) } });
    expect(e?.value).toBeNull();
    expect((e?.payload["trackName"] as string).length).toBe(200);
    expect(e?.payload["artistIds"]).toEqual([]);
  });

  it("gives the same play the same id every time, so a re-fetch cannot duplicate it", () => {
    expect(c.normalize(play(2))[0]?.externalId).toBe(c.normalize(play(2))[0]?.externalId);
    expect(c.normalize(play(2))[0]?.externalId).not.toBe(c.normalize(play(3))[0]?.externalId);
  });
});

describe("incrementalSync", () => {
  it("requests 50 items with no cursor on the first call and returns the reported checkpoint", async () => {
    const items = [play(2), play(1), play(0)];
    const f = fakeFetch([jsonResponse(recentlyPlayed(items, "12345"))]);
    const page = await connector(f.fn).incrementalSync(ctx, null);
    expect(f.calls[0]?.url.searchParams.get("limit")).toBe("50");
    expect(f.calls[0]?.url.searchParams.has("after")).toBe(false);
    expect((f.calls[0]?.init?.headers as Record<string, string>)["authorization"]).toBe("Bearer access-token");
    expect(page.items).toHaveLength(3);
    expect(page.nextCursor).toBeNull();
    expect(page.checkpoint).toBe("12345");
  });

  it("passes the cursor as `after` and continues while pages are full", async () => {
    const full = Array.from({ length: 50 }, (_, i) => play(i));
    const f = fakeFetch([jsonResponse(recentlyPlayed(full, "999"))]);
    const page = await connector(f.fn).incrementalSync(ctx, "555");
    expect(f.calls[0]?.url.searchParams.get("after")).toBe("555");
    expect(page.nextCursor).toBe("999");
    expect(page.checkpoint).toBe("999");
  });

  it("stops if a full page does not advance the cursor, to avoid looping forever", async () => {
    const full = Array.from({ length: 50 }, (_, i) => play(i));
    const f = fakeFetch([jsonResponse(recentlyPlayed(full, "555"))]);
    expect((await connector(f.fn).incrementalSync(ctx, "555")).nextCursor).toBeNull();
  });

  it("derives a checkpoint from the newest play when Spotify omits cursors, and keeps none for empty pages", async () => {
    const f = fakeFetch([jsonResponse({ items: [play(4), play(9)] }), jsonResponse({ items: [] })]);
    const c = connector(f.fn);
    expect((await c.incrementalSync(ctx, null)).checkpoint).toBe(String(SPOTIFY_BASE + 9 * 240_000));
    expect((await c.incrementalSync(ctx, null)).checkpoint).toBeNull();
  });

  it("rejects a cursor that is not a millisecond timestamp, before any request", async () => {
    const f = fakeFetch([]);
    for (const bad of ["abc", "-1", "1.5", "1e3", "99999999999999999999"]) {
      const e = await errorOf(connector(f.fn).incrementalSync(ctx, bad));
      expect(e).toMatchObject({ retryable: false, code: "invalid_cursor" });
    }
    expect(f.calls).toHaveLength(0);
  });

  it("rejects an unexpected response shape", async () => {
    for (const body of [{}, { items: "no" }, [], null]) {
      const e = await errorOf(connector(fakeFetch([jsonResponse(body)]).fn).incrementalSync(ctx, null));
      expect(e).toMatchObject({ retryable: false, code: "bad_response" });
    }
    const notJson = await errorOf(connector(fakeFetch([new Response("<html>")]).fn).incrementalSync(ctx, null));
    expect(notJson).toMatchObject({ retryable: false, code: "bad_response" });
  });
});

describe("error handling", () => {
  it("calls the global fetch without a receiver, as Workers requires", async () => {
    const stub = vi.fn(function (this: unknown) {
      if (this !== undefined) throw new TypeError("Illegal invocation");
      return Promise.resolve(jsonResponse(recentlyPlayed([play(1)], "1")));
    });
    vi.stubGlobal("fetch", stub);
    try {
      const page = await new SpotifyConnector({ getAccessToken: async () => "tok" }).incrementalSync(ctx, null);
      expect(page.items).toHaveLength(1);
      expect(stub).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("forces one token refresh on 401, then succeeds", async () => {
    const forced: boolean[] = [];
    const f = fakeFetch([new Response("", { status: 401 }), jsonResponse(recentlyPlayed([play(1)], "1"))]);
    const page = await connector(f.fn, async (force) => (forced.push(force), force ? "fresh" : "stale")).incrementalSync(ctx, null);
    expect(forced).toEqual([false, true]);
    expect((f.calls[1]?.init?.headers as Record<string, string>)["authorization"]).toBe("Bearer fresh");
    expect(page.items).toHaveLength(1);
  });

  it("fails permanently when the refreshed token is also rejected", async () => {
    const f = fakeFetch([new Response("", { status: 401 }), new Response("", { status: 401 })]);
    expect(await errorOf(connector(f.fn).incrementalSync(ctx, null))).toMatchObject({ retryable: false, code: "unauthorized" });
    expect(f.calls).toHaveLength(2);
  });

  it("treats 403 as permanent", async () => {
    const f = fakeFetch([new Response("", { status: 403 })]);
    expect(await errorOf(connector(f.fn).incrementalSync(ctx, null))).toMatchObject({ retryable: false, code: "forbidden" });
  });

  it("treats 429 as retryable and carries Retry-After", async () => {
    const f = fakeFetch([new Response("", { status: 429, headers: { "retry-after": "17" } })]);
    expect(await errorOf(connector(f.fn).incrementalSync(ctx, null))).toMatchObject({ retryable: true, retryAfterMs: 17_000, code: "rate_limited" });
  });

  it("treats 5xx and network failures as retryable", async () => {
    expect(await errorOf(connector(fakeFetch([new Response("", { status: 503 })]).fn).incrementalSync(ctx, null))).toMatchObject({ retryable: true, code: "provider_error" });
    expect(await errorOf(connector(fakeFetch([new TypeError("connection reset")]).fn).incrementalSync(ctx, null))).toMatchObject({ retryable: true, code: "network_error" });
  });

  it("propagates token-provider failures unchanged", async () => {
    const tokens = async () => Promise.reject(new ConnectorError("gone", false, undefined, "invalid_grant"));
    expect(await errorOf(connector(fakeFetch([]).fn, tokens).incrementalSync(ctx, null))).toMatchObject({ code: "invalid_grant" });
  });

  it("never copies a response body, token, or secret into an error message", async () => {
    const secret = "super-secret-body-xyz";
    for (const status of [400, 403, 429, 500]) {
      const f = fakeFetch([new Response(JSON.stringify({ error: { message: secret } }), { status })]);
      const e = await errorOf(connector(f.fn, async () => "tok-abc-123").incrementalSync(ctx, null));
      expect(`${e?.message} ${e?.code}`).not.toContain(secret);
      expect(`${e?.message} ${e?.code}`).not.toContain("tok-abc-123");
    }
  });
});
