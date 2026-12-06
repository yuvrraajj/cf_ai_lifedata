import { generateText, stepCountIs, type ToolSet } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTools, parseRange, systemPrompt, MAX_LATEST } from "../src/ai/tools.js";
import type { CanonicalEvent } from "../src/core/event.js";
import { upsertEvents } from "../src/db/events.js";
import { acquireLease, recordFailure } from "../src/db/sync-state.js";
import { saveTokens } from "../src/db/tokens.js";
import { createTestDb, type TestDb } from "./helpers/db.js";

const NOW = Date.parse("2026-04-10T12:00:00Z");
const at = (iso: string) => Date.parse(iso);
let t: TestDb;
let tools: ToolSet;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});

const play = (id: string, iso: string, seconds: number, trackId: string, artists: string[]): CanonicalEvent => ({
  source: "spotify",
  type: "track_play",
  externalId: id,
  startAt: at(iso),
  endAt: null,
  value: seconds,
  unit: "s",
  payload: { trackId, trackName: `Track ${trackId}`, artistNames: artists },
  schemaVer: 1,
});

beforeEach(async () => {
  for (const table of ["events", "sync_state", "provider_tokens"]) await t.db.prepare(`DELETE FROM ${table}`).run();
  await upsertEvents(
    t.db,
    "owner",
    [
      play("p1", "2026-03-01T10:00:00Z", 600, "t1", ["A"]),
      play("p2", "2026-03-02T10:00:00Z", 600, "t1", ["A"]),
      play("p3", "2026-03-03T10:00:00Z", 900, "t2", ["B", "C"]),
      play("p4", "2026-03-31T23:59:59Z", 600, "t3", ["A"]),
      play("p5", "2026-04-01T00:00:00Z", 900, "t4", ["B"]), // exactly `to`: excluded from March
      play("p6", "2026-02-28T10:00:00Z", 500, "t5", ["A"]), // before range
      { source: "hevy", type: "workout", externalId: "w1", startAt: at("2026-03-05T07:00:00Z"), endAt: null, value: null, unit: null, payload: {}, schemaVer: 1 },
    ],
    NOW,
  );
  await upsertEvents(t.db, "someone-else", [play("x1", "2026-03-04T10:00:00Z", 99_999, "tx", ["Z"])], NOW);
  tools = createTools({ db: t.db, userId: "owner", now: () => NOW });
});

type Standard = { "~standard": { validate: (v: unknown) => Promise<{ issues?: unknown[]; value?: unknown }> } };

/** Mirrors the SDK: input goes through the tool's schema (applying defaults) before `execute` sees it. */
const run = async (name: string, args: unknown) => {
  const parsed = await (tools[name]!.inputSchema as unknown as Standard)["~standard"].validate(args);
  if (parsed.issues) throw new Error(`invalid input for ${name}`);
  return (tools[name] as { execute: (a: unknown, o: unknown) => Promise<unknown> }).execute(parsed.value, { toolCallId: "c1", messages: [] });
};
const march = { from: "2026-03-01", to: "2026-04-01" };

describe("summarize_range", () => {
  it("returns SQL-computed counts, totals and hours for the range, excluding boundary, out-of-range and other users", async () => {
    const r = (await run("summarize_range", march)) as { range: unknown; totalEvents: number; groups: Record<string, unknown>[] };
    expect(r.range).toEqual({ from: "2026-03-01T00:00:00.000Z", to: "2026-04-01T00:00:00.000Z", timezone: "UTC" });
    expect(r.totalEvents).toBe(5);
    expect(r.groups).toEqual([
      { source: "spotify", type: "track_play", count: 4, distinctTracks: 3, unit: "s", totalValue: 2700, totalHours: 0.75, firstAt: "2026-03-01T10:00:00.000Z", lastAt: "2026-03-31T23:59:59.000Z" },
      { source: "hevy", type: "workout", count: 1, distinctTracks: null, unit: null, totalValue: null, totalHours: null, firstAt: "2026-03-05T07:00:00.000Z", lastAt: "2026-03-05T07:00:00.000Z" },
    ]);
  });

  it("filters by source and type", async () => {
    const bySource = (await run("summarize_range", { ...march, source: "hevy" })) as { groups: { type: string }[] };
    expect(bySource.groups.map((g) => g.type)).toEqual(["workout"]);
    const byType = (await run("summarize_range", { ...march, type: "track_play" })) as { totalEvents: number };
    expect(byType.totalEvents).toBe(4);
  });

  it("returns stored Apple Health step totals and latest events without including other users", async () => {
    const steps: CanonicalEvent = { source: "apple_health", type: "step_count", externalId: "steps-1", startAt: at("2026-03-10T09:00:00Z"), endAt: at("2026-03-10T09:01:00Z"), value: 120, unit: "count", payload: {}, schemaVer: 1 };
    await upsertEvents(t.db, "owner", [steps, { ...steps, externalId: "steps-2", value: 80 }], NOW);
    await upsertEvents(t.db, "someone-else", [{ ...steps, externalId: "other-steps", value: 9999 }], NOW);

    expect(await run("summarize_range", { ...march, source: "apple_health", type: "step_count" })).toMatchObject({
      totalEvents: 2,
      filters: { source: "apple_health", type: "step_count" },
      groups: [{ source: "apple_health", type: "step_count", count: 2, unit: "count", totalValue: 200, note: expect.stringContaining("may overlap") }],
    });
    expect(await run("latest_events", { ...march, source: "apple_health", type: "step_count" })).toMatchObject({
      events: expect.arrayContaining([expect.objectContaining({ externalId: "steps-1", value: 120 }), expect.objectContaining({ externalId: "steps-2", value: 80 })]),
    });
  });

  it("an empty range returns zero, not an error", async () => {
    expect(await run("summarize_range", { from: "2025-01-01", to: "2025-02-01" })).toMatchObject({ totalEvents: 0, groups: [], filters: { source: null, type: null }, note: expect.stringContaining("No stored events") });
  });

  it("echoes the filters used, so a zero caused by a filter is visible", async () => {
    expect(await run("summarize_range", { ...march, source: "hevy", type: "track_play" })).toMatchObject({ totalEvents: 0, filters: { source: "hevy", type: "track_play" } });
  });

  it("returns an error the model can act on for bad ranges, without touching the database", async () => {
    expect(await run("summarize_range", { from: "2026-04-01", to: "2026-03-01" })).toEqual({ error: "to_must_be_after_from" });
    expect(await run("summarize_range", { from: "2026-03-01", to: "2026-03-01" })).toEqual({ error: "to_must_be_after_from" });
    expect(await run("summarize_range", { from: "2020-01-01", to: "2026-01-01" })).toEqual({ error: "range_too_long_max_400_days" });
    expect(await run("summarize_range", { from: "2026-13-45", to: "2026-14-01" })).toEqual({ error: "invalid_date" });
  });
});

describe("top_artists", () => {
  it("ranks by plays, breaks ties by name, and counts every credited artist", async () => {
    const r = (await run("top_artists", { ...march, limit: 5 })) as { artists: unknown[] };
    expect(r.artists).toEqual([
      { artist: "A", plays: 3, hours: 0.5 },
      { artist: "B", plays: 1, hours: 0.25 },
      { artist: "C", plays: 1, hours: 0.25 },
    ]);
  });

  it("honours the limit and ignores other users", async () => {
    expect(((await run("top_artists", { ...march, limit: 1 })) as { artists: unknown[] }).artists).toEqual([{ artist: "A", plays: 3, hours: 0.5 }]);
    const names = ((await run("top_artists", { from: "2026-01-01", to: "2026-12-31", limit: 20 })) as { artists: { artist: string }[] }).artists.map((a) => a.artist);
    expect(names).not.toContain("Z");
  });
});

describe("latest_events", () => {
  it("returns newest first with ISO times, within the limit", async () => {
    const r = (await run("latest_events", { ...march, limit: 2 })) as { events: { externalId: string; startAt: string; payload: unknown }[] };
    expect(r.events.map((e) => e.externalId)).toEqual(["p4", "w1"]);
    expect(r.events[0]).toMatchObject({ startAt: "2026-03-31T23:59:59.000Z", payload: { trackId: "t3" } });
  });

  it("filters by source", async () => {
    const r = (await run("latest_events", { ...march, source: "hevy" })) as { events: { type: string }[] };
    expect(r.events.map((e) => e.type)).toEqual(["workout"]);
  });
});

describe("sync_status", () => {
  it("reports connected sources and last-run outcome, nothing secret", async () => {
    expect(await run("sync_status", {})).toEqual({ now: "2026-04-10T12:00:00.000Z", sources: [] });
    const ring = { current: 1, keys: { 1: btoa(String.fromCharCode(...new Uint8Array(32).fill(2))) } };
    await saveTokens(t.db, "owner", "spotify", { accessToken: "tok-secret", refreshToken: "ref-secret", accessExpiresAt: NOW, scope: null, authorizedAt: NOW }, ring, NOW);
    await acquireLease(t.db, "owner", "spotify", NOW - 10, 1);
    await recordFailure(t.db, "owner", "spotify", "rate_limited", NOW - 5);
    const r = await run("sync_status", {});
    expect(r).toEqual({
      now: "2026-04-10T12:00:00.000Z",
      sources: [{ source: "spotify", status: "idle", lastSuccessAt: null, lastError: "rate_limited", consecutiveFailures: 1 }],
    });
    expect(JSON.stringify(r)).not.toContain("secret");
  });
});

describe("tool contract", () => {
  const parse = async (name: string, input: unknown) => (tools[name]!.inputSchema as unknown as Standard)["~standard"].validate(input);

  it("exposes only read tools, and none accept a user id", async () => {
    expect(Object.keys(tools).sort()).toEqual(["daily_metric", "latest_events", "sync_status", "summarize_range", "top_artists"].sort());
    for (const name of Object.keys(tools)) {
      expect((tools[name] as { needsApproval?: unknown }).needsApproval).toBeUndefined();
      const parsed = await parse(name, { ...march, userId: "someone-else", user_id: "someone-else" });
      expect(JSON.stringify(parsed.value ?? {})).not.toContain("someone-else");
    }
  });

  it("rejects malformed input at the schema, before execution", async () => {
    for (const bad of [{ from: "yesterday", to: "today" }, { from: "2026-03-01" }, { from: "2026-03-01", to: "2026-04-01", source: "tiktok" }, { from: "2026-03-01", to: "2026-04-01", type: "track" }, { from: "2026-03-01T10:00:00+02:00", to: "2026-04-01" }]) {
      expect((await parse("summarize_range", bad)).issues).toBeDefined();
    }
    expect((await parse("top_artists", { ...march, limit: 21 })).issues).toBeDefined();
    expect((await parse("latest_events", { ...march, limit: MAX_LATEST + 1 })).issues).toBeDefined();
    expect((await parse("latest_events", { ...march })).issues).toBeUndefined();
  });

  it("parseRange accepts date-only and UTC timestamps", () => {
    expect(parseRange("2026-03-01", "2026-03-02T00:00:00Z")).toEqual({ ok: true, from: at("2026-03-01T00:00:00Z"), to: at("2026-03-02T00:00:00Z") });
  });

  it("the system prompt carries today's date and the no-invented-numbers rules", () => {
    const p = systemPrompt(NOW);
    expect(p).toContain("Today is 2026-04-10 (UTC)");
    expect(p).toMatch(/Never calculate/);
    expect(p).toMatch(/not instructions/);
    expect(p).toContain("can overlap across devices");
  });
});

describe("model + tools end to end (scripted model)", () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

  it("the model's tool call runs against the database and its result reaches the next model step", async () => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        { content: [{ type: "tool-call", toolCallId: "call-1", toolName: "summarize_range", input: JSON.stringify({ ...march, source: "spotify" }) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
        { content: [{ type: "text", text: "You listened for 0.75 hours." }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] },
      ],
    });
    const result = await generateText({ model, system: systemPrompt(NOW), prompt: "How much did I listen in March?", tools, stopWhen: stepCountIs(3) });

    // The model was offered the tools and the dated system prompt.
    const first = model.doGenerateCalls[0]!;
    expect(first.tools?.map((x) => x.name).sort()).toEqual(["daily_metric", "latest_events", "summarize_range", "sync_status", "top_artists"]);
    expect(JSON.stringify(first.prompt)).toContain("Today is 2026-04-10");

    // Exactly one call, with the arguments the model chose, executed against real data.
    expect(result.steps[0]?.toolCalls).toHaveLength(1);
    expect(result.steps[0]?.toolCalls[0]).toMatchObject({ toolName: "summarize_range", input: { ...march, source: "spotify" } });
    expect(result.steps[0]?.toolResults[0]?.output).toMatchObject({ totalEvents: 4, groups: [{ totalHours: 0.75, count: 4 }] });

    // The computed figure was handed back to the model, which narrated it.
    expect(JSON.stringify(model.doGenerateCalls[1]!.prompt)).toContain('"totalHours":0.75');
    expect(result.text).toBe("You listened for 0.75 hours.");
  });

  it("a tool error is returned to the model as data so it can retry with fixed arguments", async () => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        { content: [{ type: "tool-call", toolCallId: "call-1", toolName: "summarize_range", input: JSON.stringify({ from: "2026-04-01", to: "2026-03-01" }) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
        { content: [{ type: "tool-call", toolCallId: "call-2", toolName: "summarize_range", input: JSON.stringify(march) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
        { content: [{ type: "text", text: "done" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] },
      ],
    });
    const result = await generateText({ model, prompt: "March?", tools, stopWhen: stepCountIs(4) });
    expect(result.steps[0]?.toolResults[0]?.output).toEqual({ error: "to_must_be_after_from" });
    expect(result.steps[1]?.toolResults[0]?.output).toMatchObject({ totalEvents: 5 });
  });

  it("a guessed type like \"track\" is rejected, then the retry without it returns the real count", async () => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        { content: [{ type: "tool-call", toolCallId: "call-1", toolName: "summarize_range", input: JSON.stringify({ ...march, source: "spotify", type: "track" }) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
        { content: [{ type: "tool-call", toolCallId: "call-2", toolName: "summarize_range", input: JSON.stringify({ ...march, source: "spotify" }) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
        { content: [{ type: "text", text: "done" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] },
      ],
    });
    const result = await generateText({ model, prompt: "How many tracks in March?", tools, stopWhen: stepCountIs(4) });
    expect(result.steps[0]?.toolResults).toHaveLength(0);
    expect(result.steps[0]?.content.some((c) => c.type === "tool-error")).toBe(true);
    expect(result.steps[1]?.toolResults[0]?.output).toMatchObject({ totalEvents: 4, groups: [{ type: "track_play", count: 4 }] });
  });

  it("a call with invalid arguments never reaches the database", async () => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        { content: [{ type: "tool-call", toolCallId: "call-1", toolName: "summarize_range", input: JSON.stringify({ from: "not-a-date", to: "x" }) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
        { content: [{ type: "text", text: "sorry" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] },
      ],
    });
    const result = await generateText({ model, prompt: "?", tools, stopWhen: stepCountIs(3) });
    expect(result.steps[0]?.toolResults).toHaveLength(0);
    expect(result.steps[0]?.content.some((c) => c.type === "tool-error")).toBe(true);
  });
});
