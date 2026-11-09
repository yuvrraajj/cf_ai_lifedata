import { SCHEMA_VERSION, type CanonicalEvent } from "../core/event.js";
import { failureFromResponse, type FetchFn } from "./spotify-oauth.js";
import { ConnectorError, type Connector, type Page, type SyncContext } from "./types.js";

const RECENTLY_PLAYED = "https://api.spotify.com/v1/me/player/recently-played";
const PAGE_LIMIT = 50;
const CURSOR = /^\d{1,16}$/;
const NAME_MAX = 200;

/** Only the fields normalization needs; everything else Spotify returns is ignored. */
export interface SpotifyPlay {
  played_at?: unknown;
  track?: unknown;
  context?: unknown;
}

export interface SpotifyConnectorDeps {
  /** `force` asks for a freshly refreshed access token after a 401. */
  getAccessToken: (force: boolean) => Promise<string>;
  fetch?: FetchFn;
  now?: () => number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clip = (s: string) => (s.length > NAME_MAX ? s.slice(0, NAME_MAX) : s);

export class SpotifyConnector implements Connector<SpotifyPlay> {
  readonly source = "spotify" as const;
  private readonly f: FetchFn;
  private readonly now: () => number;

  constructor(private readonly deps: SpotifyConnectorDeps) {
    // Workers throws "Illegal invocation" if the global fetch is called as a method of another object.
    this.f = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
  }

  backfill(ctx: SyncContext, cursor: string | null): Promise<Page<SpotifyPlay>> {
    return this.incrementalSync(ctx, cursor);
  }

  async incrementalSync(_ctx: SyncContext, cursor: string | null): Promise<Page<SpotifyPlay>> {
    if (cursor !== null && !CURSOR.test(cursor)) throw new ConnectorError("invalid cursor", false, undefined, "invalid_cursor");
    const url = new URL(RECENTLY_PLAYED);
    url.searchParams.set("limit", String(PAGE_LIMIT));
    if (cursor !== null) url.searchParams.set("after", cursor);

    const body = await this.get(url.toString());
    if (!isObject(body) || !Array.isArray(body["items"])) {
      throw new ConnectorError("unexpected response shape", false, undefined, "bad_response");
    }
    const items = body["items"] as SpotifyPlay[];

    const cursors = isObject(body["cursors"]) ? body["cursors"] : null;
    const reported = cursors && typeof cursors["after"] === "string" && CURSOR.test(cursors["after"]) ? cursors["after"] : null;
    const newest = items.reduce((max, it) => {
      const t = typeof it.played_at === "string" ? Date.parse(it.played_at) : Number.NaN;
      return Number.isFinite(t) && t > max ? t : max;
    }, 0);
    const checkpoint = reported ?? (newest > 0 ? String(newest) : null);

    // A full page may have more behind it; a short page means the traversal is complete.
    const more = items.length >= PAGE_LIMIT && checkpoint !== null && checkpoint !== cursor;
    return { items, nextCursor: more ? checkpoint : null, checkpoint };
  }

  normalize(raw: SpotifyPlay): CanonicalEvent[] {
    if (typeof raw.played_at !== "string" || !isObject(raw.track)) return [];
    const startAt = Date.parse(raw.played_at);
    const t = raw.track;
    // Local files and anything without a Spotify id cannot be keyed stably.
    if (!Number.isFinite(startAt) || typeof t["id"] !== "string" || t["id"] === "") return [];
    const durationMs = typeof t["duration_ms"] === "number" && Number.isFinite(t["duration_ms"]) ? t["duration_ms"] : null;
    const artists = Array.isArray(t["artists"]) ? t["artists"].filter(isObject) : [];
    const album = isObject(t["album"]) ? t["album"] : null;
    const context = isObject(raw.context) ? raw.context : null;

    return [
      {
        source: "spotify",
        type: "track_play",
        externalId: `${raw.played_at}:${t["id"]}`,
        startAt,
        endAt: null,
        value: durationMs === null ? null : durationMs / 1000,
        unit: durationMs === null ? null : "s",
        payload: {
          trackId: t["id"],
          trackName: typeof t["name"] === "string" ? clip(t["name"]) : null,
          artistIds: artists.map((a) => a["id"]).filter((id): id is string => typeof id === "string").slice(0, 10),
          artistNames: artists.map((a) => a["name"]).filter((n): n is string => typeof n === "string").map(clip).slice(0, 10),
          albumId: album && typeof album["id"] === "string" ? album["id"] : null,
          durationMs,
          contextType: context && typeof context["type"] === "string" ? context["type"] : null,
        },
        schemaVer: SCHEMA_VERSION,
      },
    ];
  }

  private async get(url: string): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.deps.getAccessToken(attempt > 0);
      let res: Response;
      try {
        res = await this.f(url, { headers: { authorization: `Bearer ${token}` } });
      } catch (e) {
        // Error name only: messages can carry URLs or provider text.
        console.warn(JSON.stringify({ event: "spotify_fetch_failed", error: e instanceof Error ? e.name : "unknown" }));
        throw new ConnectorError("spotify unreachable", true, undefined, "network_error");
      }
      // One forced refresh covers a token revoked or expired between our check and the call.
      if (res.status === 401 && attempt === 0) continue;
      if (res.status === 401) throw new ConnectorError("spotify rejected the access token", false, undefined, "unauthorized");
      if (res.status === 403) throw new ConnectorError("spotify forbids this account or scope", false, undefined, "forbidden");
      if (!res.ok) throw await failureFromResponse(res, "spotify", this.now());
      try {
        return await res.json();
      } catch {
        throw new ConnectorError("spotify returned invalid JSON", false, undefined, "bad_response");
      }
    }
  }
}
