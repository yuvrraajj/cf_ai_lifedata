import { streamText } from "ai";
import { createWorkersAI } from "workers-ai-provider";
import { describe, expect, it } from "vitest";
import { cleanSseEvent, dedupeStream, withDedupedStream } from "../src/ai/dedupe.js";

// Shape captured from @cf/meta/llama-3.3-70b-instruct-fp8-fast: the token is in both fields.
const both = (content: string) =>
  `data: ${JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
    response: content,
    tool_calls: [],
  })}\n\n`;
const finish = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 } })}\n\ndata: [DONE]\n\n`;
const NATIVE_ONLY = [`data: ${JSON.stringify({ response: "Hi" })}\n\n`, `data: ${JSON.stringify({ response: " there" })}\n\n`, "data: [DONE]\n\n"];
const PIECES = ["Hello", ", how", " are you", "?"];

function streamOf(parts: string[], split = 0): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(parts.join(""));
  const size = split > 0 ? split : bytes.length;
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}

async function readAll(s: ReadableStream<Uint8Array>): Promise<string> {
  const reader = s.getReader();
  const dec = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + dec.decode();
    out += dec.decode(value, { stream: true });
  }
}

function fakeAi(parts: string[]): Ai {
  return { run: async () => streamOf(parts, 17) } as unknown as Ai;
}

async function textFrom(ai: Ai): Promise<string> {
  const result = streamText({ model: createWorkersAI({ binding: ai })("@cf/meta/llama-3.3-70b-instruct-fp8-fast"), prompt: "hi" });
  let text = "";
  for await (const delta of result.textStream) text += delta;
  return text;
}

describe("cleanSseEvent", () => {
  it("drops the native copy when the OpenAI-style delta carries the same content", () => {
    const out = JSON.parse(cleanSseEvent(both("Hello").trim()).slice("data: ".length)) as Record<string, unknown>;
    expect(out).not.toHaveProperty("response");
    // An empty native tool_calls array is harmless, so it is left alone.
    expect(out["tool_calls"]).toEqual([]);
    expect(out["choices"]).toEqual([{ index: 0, delta: { content: "Hello" }, finish_reason: null }]);
  });

  it("keeps native-only chunks, [DONE], comments and non-JSON lines unchanged", () => {
    for (const e of ['data: {"response":"Hi"}', "data: [DONE]", ": keep-alive", "data: not json", "event: ping"]) {
      expect(cleanSseEvent(e)).toBe(e);
    }
  });

  it("keeps a native tool_calls array when the delta carries none", () => {
    const e = `data: ${JSON.stringify({ choices: [{ delta: { content: "" } }], tool_calls: [{ name: "x", arguments: {} }] })}`;
    expect(JSON.parse(cleanSseEvent(e).slice(6))).toHaveProperty("tool_calls");
  });

  it("drops native tool_calls only when the delta has the same calls", () => {
    const calls = [{ index: 0, id: "c1", function: { name: "lookup", arguments: "{}" } }];
    const e = `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls } }], tool_calls: [{ name: "lookup" }] })}`;
    const out = JSON.parse(cleanSseEvent(e).slice(6)) as Record<string, unknown>;
    expect(out).not.toHaveProperty("tool_calls");
    expect(out["choices"]).toEqual([{ delta: { tool_calls: calls } }]);
  });
});

describe("dedupeStream", () => {
  it.each([0, 1, 5, 13])("gives the same output however the bytes are split (chunk size %i)", async (split) => {
    const parts = [...PIECES.map(both), finish];
    const out = await readAll(dedupeStream(streamOf(parts, split)));
    const events = out.split("\n\n").filter(Boolean);
    expect(events).toHaveLength(parts.join("").split("\n\n").filter(Boolean).length);
    expect(out).not.toContain('"response"');
    expect(out.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("emits events as they arrive instead of buffering the whole stream", async () => {
    let enqueue!: (s: string) => void;
    const source = new ReadableStream<Uint8Array>({ start: (c) => (enqueue = (s) => c.enqueue(new TextEncoder().encode(s))) });
    const reader = dedupeStream(source).getReader();
    enqueue(both("Hello"));
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"content":"Hello"');
  });

  it("handles CRLF event boundaries", async () => {
    const crlf = both("Hi").replace("\n\n", "\r\n\r\n");
    expect(await readAll(dedupeStream(streamOf([crlf])))).not.toContain('"response"');
  });
});

describe("withDedupedStream through the real workers-ai-provider", () => {
  const stream = [...PIECES.map(both), finish];

  it("streams each token exactly once", async () => {
    expect(await textFrom(withDedupedStream(fakeAi(stream)))).toBe("Hello, how are you?");
  });

  it("still streams native-only models correctly", async () => {
    expect(await textFrom(withDedupedStream(fakeAi(NATIVE_ONLY)))).toBe("Hi there");
  });

  it("passes non-stream results and other properties through untouched", async () => {
    const ai = { run: async () => ({ response: "plain" }), other: () => "x" } as unknown as Ai;
    const wrapped = withDedupedStream(ai);
    expect(await wrapped.run("@cf/x" as never, {} as never)).toEqual({ response: "plain" });
    expect((wrapped as unknown as { other: () => string }).other()).toBe("x");
  });

  // Canary: when this starts failing, upstream fixed the duplication and the shim can be deleted.
  it("canary: the unwrapped provider still duplicates tokens", async () => {
    expect(await textFrom(fakeAi(stream))).toBe("HelloHello, how, how are you are you??");
  });
});
