import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "../src/api/router.js";
import type { IngestQueue } from "../src/api/apple-health-ingest.js";
import { countEvents } from "../src/db/events.js";
import { createIngestToken } from "../src/db/ingest-tokens.js";
import { recordReceivedBatch } from "../src/db/batches.js";
import { processDeadLetter, processIngestMessage, type QueueMessageLike } from "../src/queues/ingest.js";
import { reconcilePendingBatches } from "../src/queues/reconcile.js";
import type { IngestMessage } from "../src/queues/types.js";
import { createTestDb, type TestDb } from "./helpers/db.js";

const DEVICE_TOKEN = "synthetic-health-device-token-only";
const OWNER_TOKEN = "synthetic-owner-api-token";
const NOW = Date.parse("2026-11-10T12:00:00Z");
const sample = {
  name: "Steps",
  source: "Synthetic Watch",
  duration: "1 minute",
  startDate: "2026-11-09T08:00:00Z",
  endDate: "2026-11-09T08:01:00Z",
  unit: "count",
  value: 22,
  type: "Steps",
};
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
  await createIngestToken(t.db, "owner", "apple-health-test-token", "apple_health", DEVICE_TOKEN, "Synthetic Shortcut", NOW);
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  for (const table of ["events", "ingest_batches"]) await t.db.prepare(`DELETE FROM ${table}`).run();
});

function fixtures() {
  const objects = new Map<string, string>();
  const sent: IngestMessage[] = [];
  const archive = {
    async put(key: string, value: string) {
      objects.set(key, value);
      return {};
    },
    async get(key: string) {
      const value = objects.get(key);
      return value === undefined ? null : { json: async <T>() => JSON.parse(value) as T };
    },
  };
  const queue: IngestQueue = { async send(message) { sent.push(message); return {}; } };
  return { objects, sent, archive, queue };
}

function request(body: unknown, token = DEVICE_TOKEN) {
  return new Request("https://example.test/v1/ingest/apple_health", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function message(body: IngestMessage) {
  const result = { acked: false, retried: false };
  const msg: QueueMessageLike<IngestMessage> = {
    body,
    ack: () => { result.acked = true; },
    retry: () => { result.retried = true; },
  };
  return { msg, result };
}

describe("Apple Health R2 and Queue flow", () => {
  it("authenticates a device token, archives raw data, and queues only its reference", async () => {
    const f = fixtures();
    const res = await handleApi(request({ batchId: "health-batch-1", samples: [sample] }), {
      DB: t.db,
      API_TOKEN: OWNER_TOKEN,
      RAW_BUCKET: f.archive as never,
      INGEST_QUEUE: f.queue,
    }, NOW);
    expect(res?.status).toBe(202);
    expect(await res?.json()).toMatchObject({ batchId: "health-batch-1", received: 1, changed: 0, duplicate: false, status: "received" });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ userId: "owner", source: "apple_health", batchId: "health-batch-1" });
    expect(JSON.stringify(f.sent[0])).not.toContain("Synthetic Watch");
    const key = f.sent[0]!.r2Key;
    expect(key).toMatch(/^owner\/apple_health\/2026\/11\/10\/health-batch-1-[a-f0-9]{64}\.json$/);
    expect(JSON.parse(f.objects.get(key)!)).toMatchObject({ samples: [{ value: 22, type: "Steps" }] });
    expect(await countEvents(t.db, "owner")).toBe(0);
    expect(await t.db.prepare("SELECT status FROM ingest_batches WHERE batch_id = ?").bind("health-batch-1").first()).toEqual({ status: "received" });
  });

  it("processes and acknowledges the batch; duplicate delivery changes no rows", async () => {
    const f = fixtures();
    await handleApi(request({ batchId: "health-batch-2", samples: [sample] }), { DB: t.db, API_TOKEN: OWNER_TOKEN, RAW_BUCKET: f.archive as never, INGEST_QUEUE: f.queue }, NOW);
    const queued = f.sent[0]!;
    const first = message(queued);
    await processIngestMessage(first.msg, { db: t.db, archive: f.archive, now: () => NOW + 100 });
    expect(first.result).toEqual({ acked: true, retried: false });
    expect(await countEvents(t.db, "owner")).toBe(1);
    expect(await t.db.prepare("SELECT status, changed_count FROM ingest_batches WHERE batch_id = ?").bind(queued.batchId).first()).toEqual({ status: "processed", changed_count: 1 });

    const duplicate = message(queued);
    await processIngestMessage(duplicate.msg, { db: t.db, archive: f.archive, now: () => NOW + 200 });
    expect(duplicate.result).toEqual({ acked: true, retried: false });
    expect(await countEvents(t.db, "owner")).toBe(1);
  });

  it("replays a same-content batch safely and rejects a reused id with different content", async () => {
    const f = fixtures();
    const body = { batchId: "health-batch-3", samples: [sample] };
    const env = { DB: t.db, API_TOKEN: OWNER_TOKEN, RAW_BUCKET: f.archive as never, INGEST_QUEUE: f.queue };
    expect((await handleApi(request(body), env, NOW))?.status).toBe(202);
    const duplicate = await handleApi(request(body), env, NOW + 1);
    expect(duplicate?.status).toBe(202);
    expect(await duplicate?.json()).toMatchObject({ duplicate: true, status: "received" });
    expect(f.sent).toHaveLength(2);
    expect((await handleApi(request({ ...body, samples: [{ ...sample, value: 23 }] }), env, NOW + 2))?.status).toBe(409);
  });

  it("retries queue publication after a 503 without losing the archived batch", async () => {
    const objects = new Map<string, string>();
    const sent: IngestMessage[] = [];
    let attempts = 0;
    const archive = { async put(key: string, value: string) { objects.set(key, value); return {}; } };
    const queue: IngestQueue = {
      async send(body) {
        if (attempts++ === 0) throw new Error("synthetic queue outage");
        sent.push(body);
        return {};
      },
    };
    const env = { DB: t.db, API_TOKEN: OWNER_TOKEN, RAW_BUCKET: archive as never, INGEST_QUEUE: queue };
    const body = { batchId: "health-batch-retry", samples: [sample] };
    expect((await handleApi(request(body), env, NOW))?.status).toBe(503);
    expect((await t.db.prepare("SELECT status FROM ingest_batches WHERE batch_id = ?").bind("health-batch-retry").first())).toEqual({ status: "received" });
    expect((await handleApi(request(body), env, NOW + 1))?.status).toBe(202);
    expect(sent).toHaveLength(1);
  });

  it("rejects owner credentials, malformed samples and missing bindings before queueing", async () => {
    const f = fixtures();
    const env = { DB: t.db, API_TOKEN: OWNER_TOKEN, RAW_BUCKET: f.archive as never, INGEST_QUEUE: f.queue };
    expect((await handleApi(request({ samples: [sample] }, OWNER_TOKEN), env, NOW))?.status).toBe(401);
    expect((await handleApi(request({ samples: [{ ...sample, extra: "no" }] }), env, NOW))?.status).toBe(422);
    expect((await handleApi(request({ samples: [sample] }), { DB: t.db, API_TOKEN: OWNER_TOKEN }, NOW))?.status).toBe(503);
    expect(f.sent).toHaveLength(0);
    expect(f.objects.size).toBe(0);
  });

  it("marks failed deliveries retryable and records dead-letter status", async () => {
    const badBody: IngestMessage = { userId: "owner", source: "apple_health", batchId: "missing-batch", r2Key: "owner/apple_health/missing.json" };
    const failed = message(badBody);
    await processIngestMessage(failed.msg, { db: t.db, archive: fixtures().archive, now: () => NOW });
    expect(failed.result).toEqual({ acked: false, retried: true });

    await handleApi(request({ batchId: "health-batch-4", samples: [sample] }), { DB: t.db, API_TOKEN: OWNER_TOKEN, RAW_BUCKET: fixtures().archive as never, INGEST_QUEUE: fixtures().queue }, NOW);
    const dead = message({ ...badBody, batchId: "health-batch-4", r2Key: (await t.db.prepare("SELECT r2_key FROM ingest_batches WHERE batch_id = ?").bind("health-batch-4").first<{ r2_key: string }>())!.r2_key });
    await processDeadLetter(dead.msg, t.db);
    expect(dead.result.acked).toBe(true);
    expect((await t.db.prepare("SELECT status, error_code FROM ingest_batches WHERE batch_id = ?").bind("health-batch-4").first())).toEqual({ status: "dead", error_code: "max_retries_exceeded" });
  });

  it("re-enqueues old received rows on the scheduled reconciliation pass", async () => {
    await recordReceivedBatch(t.db, "owner", "stale-batch", { source: "apple_health", sha256: "synthetic-hash", receivedCount: 1, r2Key: "owner/apple_health/2026/11/10/stale.json" }, NOW - 10 * 60_000);
    await recordReceivedBatch(t.db, "owner", "fresh-batch", { source: "apple_health", sha256: "synthetic-hash-2", receivedCount: 1, r2Key: "owner/apple_health/2026/11/10/fresh.json" }, NOW);
    const f = fixtures();
    expect(await reconcilePendingBatches(t.db, f.queue, NOW)).toEqual({ examined: 1, enqueued: 1, failed: 0 });
    expect(f.sent).toEqual([{ userId: "owner", source: "apple_health", batchId: "stale-batch", r2Key: "owner/apple_health/2026/11/10/stale.json" }]);
  });
});
