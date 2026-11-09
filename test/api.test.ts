import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "../src/api/router.js";
import { MAX_EVENTS_PER_BATCH } from "../src/core/ingest.js";
import { createIngestToken } from "../src/db/ingest-tokens.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { ev } from "./helpers/events.js";

const TOKEN = "synthetic-test-token";
const DEVICE_TOKENS: Record<string, string> = {
  apple_health: "synthetic-apple-health-device-token",
  hevy: "synthetic-hevy-device-token",
  mock: "synthetic-mock-device-token",
};
const NOW = 2_000_000_000_000;
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
  for (const [source, token] of Object.entries(DEVICE_TOKENS)) {
    await createIngestToken(t.db, "owner", `test-${source}`, source as "apple_health" | "hevy" | "mock", token, "synthetic test", NOW);
  }
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  await t.db.prepare("DELETE FROM events").run();
  await t.db.prepare("DELETE FROM ingest_batches").run();
});

function call(path: string, init: RequestInit & { auth?: string | null } = {}, now = NOW) {
  const { auth, ...rest } = init;
  const headers = new Headers(rest.headers);
  const source = /^\/v1\/ingest\/([a-z_]{1,32})$/.exec(path)?.[1];
  const credential = auth === undefined ? (source && DEVICE_TOKENS[source] ? `Bearer ${DEVICE_TOKENS[source]}` : `Bearer ${TOKEN}`) : auth;
  if (credential) headers.set("authorization", credential);
  return handleApi(new Request(`https://example.test${path}`, { ...rest, headers }), { API_TOKEN: TOKEN, DB: t.db }, now) as Promise<Response>;
}

const post = (source: string, body: unknown, now = NOW) =>
  call(`/v1/ingest/${source}`, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }, now);

async function listAll(query = "limit=3"): Promise<{ values: (number | null)[]; pages: number }> {
  const values: (number | null)[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const res = await call(`/v1/events?${query}${cursor ? `&cursor=${cursor}` : ""}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { value: number | null }[]; nextCursor: string | null };
    values.push(...body.items.map((i) => i.value));
    cursor = body.nextCursor;
    pages++;
  } while (cursor);
  return { values, pages };
}

describe("authentication", () => {
  it("rejects every /v1 route without a valid bearer token", async () => {
    for (const [path, init] of [
      ["/v1/events", {}],
      ["/v1/ingest/mock", { method: "POST" }],
      ["/v1/nope", {}],
    ] as const) {
      expect((await call(path, { ...init, auth: null })).status).toBe(401);
      expect((await call(path, { ...init, auth: "Bearer wrong" })).status).toBe(401);
    }
  });

  it("does not accept the token as a query parameter on REST routes", async () => {
    const res = await handleApi(new Request(`https://example.test/v1/events?token=${TOKEN}`), { API_TOKEN: TOKEN, DB: t.db }, NOW);
    expect(res?.status).toBe(401);
  });

  it("returns 404 and 405 only after authentication", async () => {
    expect((await call("/v1/nope")).status).toBe(404);
    expect((await call("/v1/events", { method: "POST" })).status).toBe(405);
    expect((await call("/v1/ingest/mock", { auth: `Bearer ${TOKEN}` })).status).toBe(405);
  });

  it("leaves non-API paths to the caller", async () => {
    expect(await handleApi(new Request("https://example.test/agents/x"), { API_TOKEN: TOKEN, DB: t.db })).toBeNull();
  });
});

describe("POST /v1/ingest/:source", () => {
  it("accepts canonical Apple Health events and idempotently replays the batch", async () => {
    const event = { ...ev(1), source: "apple_health", type: "step_count", unit: "count", payload: { sampleType: "step_count" } };
    const body = { batchId: "health-sample-1", events: [event] };
    expect(await (await post("apple_health", body)).json()).toMatchObject({ received: 1, changed: 1, duplicate: false });
    expect(await (await post("apple_health", body)).json()).toMatchObject({ received: 1, changed: 1, duplicate: true });
    expect((await listAll()).values).toEqual([event.value]);
  });

  it("stores events, and posting the same batch twice leaves the row count unchanged", async () => {
    const body = { events: [ev(1), ev(2), ev(3)] };
    const first = await post("mock", body);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ received: 3, changed: 3, duplicate: false });

    const second = await post("mock", body, NOW + 1000);
    expect(await second.json()).toMatchObject({ received: 3, changed: 0 });
    expect((await listAll()).values).toEqual([1, 2, 3]);
  });

  it("replays a batchId without touching the data", async () => {
    const body = { batchId: "batch-1", events: [ev(1), ev(2)] };
    await post("mock", body);
    const replay = await post("mock", body, NOW + 1000);
    expect(await replay.json()).toEqual({ batchId: "batch-1", received: 2, changed: 2, duplicate: true });
    expect((await listAll()).values).toEqual([1, 2]);
  });

  it("rejects a reused batchId carrying different content", async () => {
    await post("mock", { batchId: "batch-1", events: [ev(1)] });
    const res = await post("mock", { batchId: "batch-1", events: [ev(2)] });
    expect(res.status).toBe(409);
    expect((await listAll()).values).toEqual([1]);
  });

  it("rejects the whole batch when any event is invalid, and writes nothing", async () => {
    const res = await post("mock", { events: [ev(1), { ...ev(2), endAt: 1 }, ev(3)] });
    expect(res.status).toBe(422);
    expect((await listAll()).values).toEqual([]);
  });

  it("does not echo submitted values in validation errors", async () => {
    const secret = "do-not-echo-9f3c";
    const res = await post("mock", { events: [{ ...ev(1), type: secret, extra: secret }] });
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain(secret);
  });

  it("enforces that each event's source matches the path", async () => {
    expect((await post("hevy", { events: [ev(1)] })).status).toBe(422);
  });

  it.each([
    ["unknown source", "nope", { events: [ev(1)] }, 401],
    ["no events", "mock", { events: [] }, 422],
    ["too many events", "mock", { events: Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, (_, i) => ev(i)) }, 422],
    ["bad batchId", "mock", { batchId: "has space", events: [ev(1)] }, 422],
    ["unknown top-level field", "mock", { events: [ev(1)], userId: "someone-else" }, 422],
    ["array body", "mock", [ev(1)], 422],
  ])("rejects %s", async (_name, source, body, status) => {
    expect((await post(source, body)).status).toBe(status);
  });

  it("rejects malformed JSON, wrong content type and oversized bodies", async () => {
    expect((await post("mock", "{not json")).status).toBe(400);
    const wrongType = await call("/v1/ingest/mock", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(wrongType.status).toBe(415);
    const big = await post("mock", JSON.stringify({ events: [], pad: "x".repeat(1_100_000) }));
    expect(big.status).toBe(413);
  });

  it("cannot be steered to another user: a userId field is rejected and rows belong to the owner", async () => {
    const steered = await post("mock", { events: [ev(1)], userId: "someone-else" });
    expect(steered.status).toBe(422);
    expect((await t.db.prepare("SELECT COUNT(*) AS n FROM events").first<{ n: number }>())?.n).toBe(0);

    await post("mock", { events: [ev(1)] });
    const row = await t.db.prepare("SELECT DISTINCT user_id FROM events").all<{ user_id: string }>();
    expect(row.results.map((r) => r.user_id)).toEqual(["owner"]);
  });
});

describe("GET /v1/events", () => {
  beforeEach(async () => {
    await post("mock", { events: Array.from({ length: 10 }, (_, i) => ev(i)) });
  });

  it("pages through all events with a cursor", async () => {
    const { values, pages } = await listAll("limit=3");
    expect(values).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(pages).toBe(4);
  });

  it("does not show rows ingested after the first page was served", async () => {
    const first = (await (await call("/v1/events?limit=5")).json()) as { nextCursor: string };
    await post("mock", { events: [ev(100, { startAt: ev(7).startAt + 1 })] }, NOW + 5000);
    const rest = (await (await call(`/v1/events?limit=50&cursor=${first.nextCursor}`)).json()) as { items: { value: number }[] };
    expect(rest.items.map((i) => i.value)).toEqual([5, 6, 7, 8, 9]);
  });

  it("returns camelCase items without exposing the user id", async () => {
    const body = (await (await call("/v1/events?limit=1")).json()) as { items: Record<string, unknown>[] };
    expect(Object.keys(body.items[0] as object).sort()).toEqual(
      ["endAt", "externalId", "ingestedAt", "payload", "schemaVer", "source", "startAt", "type", "unit", "value"],
    );
  });

  it("rejects a cursor reused with different filters, and tampered cursors", async () => {
    const first = (await (await call("/v1/events?limit=2&type=steps")).json()) as { nextCursor: string };
    expect((await call(`/v1/events?limit=2&type=workout&cursor=${first.nextCursor}`)).status).toBe(400);
    expect((await call(`/v1/events?limit=2&type=steps&cursor=${first.nextCursor}x`)).status).toBe(400);
    expect((await call("/v1/events?cursor=garbage")).status).toBe(400);
  });

  it.each([
    "limit=0", "limit=201", "limit=abc", "limit=-1", "from=abc", "from=-5", "to=1.5",
    "source=nope", "type=BAD", "type=a%27%3B%20DROP%20TABLE%20events%3B--", "userId=someone-else", "offset=5",
  ])("rejects invalid query %s", async (q) => {
    expect((await call(`/v1/events?${q}`)).status).toBe(400);
  });

  it("filters by time range, source and type", async () => {
    await post("hevy", { events: [ev(50, { source: "hevy", type: "workout" })] });
    expect((await listAll("source=hevy&limit=5")).values).toEqual([50]);
    expect((await listAll(`type=workout&limit=5`)).values).toEqual([50]);
    expect((await listAll(`from=${ev(8).startAt}&limit=5`)).values).toEqual([8, 9, 50]);
  });

  it("survives injection attempts in values that are accepted", async () => {
    await post("mock", { events: [ev(200, { externalId: "x'); DROP TABLE events;--" })] });
    const count = await t.db.prepare("SELECT COUNT(*) AS n FROM events").first<{ n: number }>();
    expect(count?.n).toBe(11);
  });
});
