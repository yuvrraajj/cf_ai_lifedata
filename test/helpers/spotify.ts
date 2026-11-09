export const SPOTIFY_BASE = Date.parse("2026-01-01T00:00:00.000Z");

/** Synthetic Spotify "recently played" item; never real data. */
export function play(i: number, over: Record<string, unknown> = {}) {
  return {
    played_at: new Date(SPOTIFY_BASE + i * 240_000).toISOString(),
    track: {
      id: `track${i}`,
      name: `Synthetic Track ${i}`,
      duration_ms: 180_000 + i,
      artists: [{ id: `artist${i % 3}`, name: `Synthetic Artist ${i % 3}` }],
      album: { id: `album${i % 5}`, images: [{ url: "https://example.invalid/x.jpg" }] },
    },
    context: { type: "playlist" },
    ...over,
  };
}

export function recentlyPlayed(items: unknown[], after?: string) {
  const newest = items.reduce<number>((m, it) => Math.max(m, Date.parse((it as { played_at: string }).played_at)), 0);
  return { items, cursors: after !== undefined ? { after } : newest ? { after: String(newest) } : null, limit: 50 };
}

export const jsonResponse = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

export interface RecordedCall {
  url: URL;
  init: RequestInit | undefined;
}

/** A fetch that replays queued responses and records calls; running out of responses fails the test loudly. */
export function fakeFetch(responses: (Response | (() => Response) | Error)[]) {
  const calls: RecordedCall[] = [];
  const queue = [...responses];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url), init });
    const next = queue.shift();
    if (next === undefined) throw new Error("fakeFetch: no response queued");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  }) as typeof fetch;
  return { fn, calls, remaining: () => queue.length };
}
