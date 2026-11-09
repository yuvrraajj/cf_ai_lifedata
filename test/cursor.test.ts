import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, type CursorPayload } from "../src/core/cursor.js";

const payload: CursorPayload = { v: 1, s: 1_700_000_000_000, src: "mock", ext: "e-1", asOf: 1_700_000_100_000, f: "[null,null,null,null]" };
const SECRET = "secret-one";

describe("cursor", () => {
  it("round-trips", async () => {
    expect(await decodeCursor(await encodeCursor(payload, SECRET), SECRET)).toEqual(payload);
  });

  it("rejects a different secret", async () => {
    expect(await decodeCursor(await encodeCursor(payload, SECRET), "secret-two")).toBeNull();
  });

  it("rejects a tampered body", async () => {
    const [, sig] = (await encodeCursor(payload, SECRET)).split(".") as [string, string];
    const forged = btoa(JSON.stringify({ ...payload, ext: "zzz" })).replace(/=+$/, "");
    expect(await decodeCursor(`${forged}.${sig}`, SECRET)).toBeNull();
  });

  it("rejects a tampered signature", async () => {
    const [body, sig] = (await encodeCursor(payload, SECRET)).split(".") as [string, string];
    const flipped = (sig.startsWith("A") ? "B" : "A") + sig.slice(1);
    expect(await decodeCursor(`${body}.${flipped}`, SECRET)).toBeNull();
  });

  it.each(["", "abc", "a.b.c", "!!!.???", "x".repeat(3000), "."])("rejects garbage %#", async (g) => {
    expect(await decodeCursor(g, SECRET)).toBeNull();
  });
});
