import { describe, expect, it } from "vitest";
import { decryptString, encryptString, type Keyring } from "../src/core/crypto.js";

const key = (fill: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)));
const ring: Keyring = { current: 1, keys: { 1: key(7) } };

describe("token encryption", () => {
  it("round-trips and never contains the plaintext", async () => {
    const { blob, version } = await encryptString("refresh-secret-123", ring, "owner:spotify");
    expect(blob).not.toContain("refresh-secret-123");
    expect(await decryptString(blob, version, ring, "owner:spotify")).toBe("refresh-secret-123");
  });

  it("uses a fresh IV, so equal plaintexts give different ciphertexts", async () => {
    const a = await encryptString("same", ring, "x");
    const b = await encryptString("same", ring, "x");
    expect(a.blob).not.toBe(b.blob);
  });

  it("is bound to its row: a blob moved to another user or source fails", async () => {
    const { blob, version } = await encryptString("secret", ring, "owner:spotify");
    await expect(decryptString(blob, version, ring, "other:spotify")).rejects.toThrow("decrypt_failed");
    await expect(decryptString(blob, version, ring, "owner:hevy")).rejects.toThrow("decrypt_failed");
  });

  it("rejects a wrong key, a tampered blob, and malformed input", async () => {
    const { blob, version } = await encryptString("secret", ring, "a");
    await expect(decryptString(blob, version, { current: 1, keys: { 1: key(9) } }, "a")).rejects.toThrow("decrypt_failed");
    const [iv, ct] = blob.split(".") as [string, string];
    const flipped = ct.slice(0, -2) + (ct.endsWith("AA") ? "BB" : "AA");
    await expect(decryptString(`${iv}.${flipped}`, version, ring, "a")).rejects.toThrow("decrypt_failed");
    for (const bad of ["", "abc", "a.b.c", "!!.!!", `${iv}.`]) {
      await expect(decryptString(bad, version, ring, "a")).rejects.toThrow("decrypt_failed");
    }
  });

  it("supports key rotation: old rows still decrypt while new writes use the new key", async () => {
    const old = await encryptString("old-secret", ring, "a");
    const rotated: Keyring = { current: 2, keys: { 1: key(7), 2: key(8) } };
    expect(await decryptString(old.blob, old.version, rotated, "a")).toBe("old-secret");
    const fresh = await encryptString("new-secret", rotated, "a");
    expect(fresh.version).toBe(2);
    await expect(decryptString(fresh.blob, 1, rotated, "a")).rejects.toThrow("decrypt_failed");
  });

  it("refuses keys that are not 32 bytes", async () => {
    await expect(encryptString("x", { current: 1, keys: { 1: btoa("short") } }, "a")).rejects.toThrow("invalid_key");
    await expect(encryptString("x", { current: 1, keys: { 1: "%%%not-base64%%%" } }, "a")).rejects.toThrow("invalid_key");
    await expect(encryptString("x", { current: 3, keys: {} }, "a")).rejects.toThrow("invalid_key");
  });
});
