import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "../src/api/router.js";
import { countEvents } from "../src/db/events.js";
import { createIngestToken } from "../src/db/ingest-tokens.js";
import { createTestDb, type TestDb } from "./helpers/db.js";

const API_TOKEN = "synthetic-owner-token";
const DEVICE_TOKEN = "synthetic-apple-health-device-token";
const NOW = Date.parse("2026-11-10T12:00:00Z");
const sample = {
  name: "Steps",
  source: "Synthetic",
  duration: "PT1M",
  startDate: "2026-11-10T00:00:00.000Z",
  endDate: "2026-11-10T00:01:00.000Z",
  unit: "count",
  value: 22,
  type: "Steps",
};
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
  await createIngestToken(t.db, "owner", "apple-health-test", "apple_health", DEVICE_TOKEN, "Synthetic test", NOW);
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  await t.db.prepare("DELETE FROM events").run();
  await t.db.prepare("DELETE FROM ingest_batches").run();
});

function post(body: unknown, token = DEVICE_TOKEN) {
  return handleApi(
    new Request("https://example.test/v1/ingest/apple_health", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { DB: t.db, API_TOKEN },
    NOW,
  ) as Promise<Response>;
}

describe("D1-only Apple Health ingest", () => {
  it("normalizes and stores samples synchronously without R2 or Queue bindings", async () => {
    const response = await post({ batchId: "steps-batch-1", samples: [sample] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ batchId: "steps-batch-1", received: 1, changed: 1, duplicate: false, status: "processed" });
    expect(await countEvents(t.db, "owner")).toBe(1);
    const row = await t.db.prepare("SELECT source, type, value, unit, payload FROM events").first<{ source: string; type: string; value: number; unit: string; payload: string }>();
    expect(row).toMatchObject({ source: "apple_health", type: "step_count", value: 22, unit: "count" });
    expect(JSON.parse(row!.payload)).toEqual({ name: "Steps", sourceName: "Synthetic", durationMs: 60_000 });
    expect(await t.db.prepare("SELECT status FROM ingest_batches WHERE batch_id = ?").bind("steps-batch-1").first()).toEqual({ status: "processed" });
  });

  it("generates a batch id when omitted and deduplicates repeated samples", async () => {
    const first = await post({ samples: [sample] });
    expect(first.status).toBe(200);
    const firstBody = await first.json() as { batchId: string };
    expect(firstBody).toMatchObject({ received: 1, changed: 1, duplicate: false, status: "processed" });
    expect(firstBody.batchId).toMatch(/^[A-Za-z0-9_-]{1,100}$/);

    const second = await post({ samples: [sample] });
    expect(second.status).toBe(200);
    const secondBody = await second.json() as { batchId: string };
    expect(secondBody).toMatchObject({ received: 1, changed: 0, duplicate: false, status: "processed" });
    expect(secondBody.batchId).not.toBe(firstBody.batchId);
    expect(await countEvents(t.db, "owner")).toBe(1);
  });

  it("replays a batch idempotently and rejects changed content under that id", async () => {
    const body = { batchId: "steps-batch-2", samples: [sample] };
    await post(body);
    const replay = await post(body);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ batchId: "steps-batch-2", received: 1, changed: 1, duplicate: true, status: "processed" });
    expect((await post({ ...body, samples: [{ ...sample, value: 23 }] })).status).toBe(409);
    expect(await countEvents(t.db, "owner")).toBe(1);
  });

  it("deduplicates the same sample across different batches by its deterministic event key", async () => {
    expect((await (await post({ batchId: "batch-a", samples: [sample] })).json())).toMatchObject({ changed: 1 });
    expect((await (await post({ batchId: "batch-b", samples: [sample] })).json())).toMatchObject({ changed: 0, duplicate: false });
    expect(await countEvents(t.db, "owner")).toBe(1);
  });

  it("requires the scoped device token and rejects invalid sample fields", async () => {
    expect((await post({ samples: [sample] }, API_TOKEN)).status).toBe(401);
    expect((await post({ samples: [{ ...sample, privateField: "not allowed" }] })).status).toBe(422);
    expect((await post({ samples: [{ ...sample, startDate: "not a date" }] })).status).toBe(422);
    const bad = await post({ samples: [sample, { ...sample, type: "Walking + Running Distance", unit: "parsecs" }] });
    expect(await bad.json()).toEqual({ error: "invalid_sample", index: 1, reason: "invalid_unit" });
    expect(await countEvents(t.db, "owner")).toBe(0);
  });
});
