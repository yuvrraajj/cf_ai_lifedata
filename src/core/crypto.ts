import { fromB64Url, toB64Url } from "./base64url.js";

/** Versioned keys let a new key encrypt while old rows stay readable during rotation. */
export interface Keyring {
  current: number;
  /** version -> standard base64 of 32 random bytes (`openssl rand -base64 32`). */
  keys: Record<number, string>;
}

export function keyringFromEnv(env: { TOKEN_ENC_KEY?: string }): Keyring | null {
  return env.TOKEN_ENC_KEY ? { current: 1, keys: { 1: env.TOKEN_ENC_KEY } } : null;
}

async function importKey(b64: string): Promise<CryptoKey> {
  let raw: string;
  try {
    raw = atob(b64.trim());
  } catch {
    throw new Error("invalid_key");
  }
  if (raw.length !== 32) throw new Error("invalid_key");
  const bytes = new Uint8Array(new ArrayBuffer(32));
  for (let i = 0; i < 32; i++) bytes[i] = raw.charCodeAt(i);
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** `aad` binds the ciphertext to its row, so a blob copied to another user or source fails to decrypt. */
export async function encryptString(
  plaintext: string,
  keyring: Keyring,
  aad: string,
): Promise<{ blob: string; version: number }> {
  const key = keyring.keys[keyring.current];
  if (key === undefined) throw new Error("invalid_key");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
    await importKey(key),
    new TextEncoder().encode(plaintext),
  );
  return { blob: `${toB64Url(iv)}.${toB64Url(new Uint8Array(ct))}`, version: keyring.current };
}

export async function decryptString(blob: string, version: number, keyring: Keyring, aad: string): Promise<string> {
  const key = keyring.keys[version];
  const [ivPart, ctPart] = blob.split(".");
  const iv = ivPart === undefined ? null : fromB64Url(ivPart);
  const ct = ctPart === undefined ? null : fromB64Url(ctPart);
  if (key === undefined || !iv || !ct || iv.length !== 12) throw new Error("decrypt_failed");
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
      await importKey(key),
      ct,
    );
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error("decrypt_failed");
  }
}
