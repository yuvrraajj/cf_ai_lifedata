// Workers AI streams each chunk with the token in two places: OpenAI-style `choices[0].delta` and the
// native top-level `response` / `tool_calls`. workers-ai-provider (3.2.1, 3.3.1 and 4.0.1) handles both
// formats without a guard, so every token is emitted twice. Remove the redundant native copy.

const EVENT_BOUNDARY = /\r?\n\r?\n/;

function dropNativeCopies(chunk: Record<string, unknown>): boolean {
  const choices = chunk["choices"];
  const delta = Array.isArray(choices)
    ? ((choices[0] as { delta?: Record<string, unknown> } | undefined)?.delta ?? null)
    : null;
  if (!delta) return false;

  let changed = false;
  // Only drop a native field when the OpenAI-style copy demonstrably carries that data.
  if (typeof delta["content"] === "string" && "response" in chunk) {
    delete chunk["response"];
    changed = true;
  }
  if (Array.isArray(delta["tool_calls"]) && delta["tool_calls"].length > 0 && "tool_calls" in chunk) {
    delete chunk["tool_calls"];
    changed = true;
  }
  return changed;
}

export function cleanSseEvent(event: string): string {
  return event
    .split("\n")
    .map((line) => {
      const m = /^data: ?(.*)$/.exec(line.replace(/\r$/, ""));
      if (!m || m[1] === undefined || !m[1].startsWith("{")) return line;
      try {
        const chunk = JSON.parse(m[1]) as Record<string, unknown>;
        return dropNativeCopies(chunk) ? `data: ${JSON.stringify(chunk)}` : line;
      } catch {
        return line;
      }
    })
    .join("\n");
}

export function dedupeStream(input: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  return input.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, controller) {
        buffer += decoder.decode(bytes, { stream: true });
        for (let m = EVENT_BOUNDARY.exec(buffer); m; m = EVENT_BOUNDARY.exec(buffer)) {
          const event = buffer.slice(0, m.index);
          buffer = buffer.slice(m.index + m[0].length);
          controller.enqueue(encoder.encode(`${cleanSseEvent(event)}\n\n`));
        }
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer.length > 0) controller.enqueue(encoder.encode(cleanSseEvent(buffer)));
      },
    }),
  );
}

/** Wraps an AI binding so streamed `run()` results are de-duplicated; everything else passes through. */
export function withDedupedStream(ai: Ai): Ai {
  return new Proxy(ai, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop !== "run" || typeof value !== "function") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (...args: unknown[]) => {
        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        return result instanceof ReadableStream ? dedupeStream(result as ReadableStream<Uint8Array>) : result;
      };
    },
  });
}
