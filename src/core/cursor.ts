export interface CursorPayload {
  v: 1;
  /** Position of the last item returned: sort key (start_at, source, external_id). */
  s: number;
  src: string;
  ext: string;
  /** Ingestion watermark fixed on the first page so later inserts do not disturb the traversal. */
  asOf: number;
  /** Filters this cursor was issued for. */
  f: string;
}

const enc = new TextEncoder();

function toB64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function encodeCursor(payload: CursorPayload, secret: string): Promise<string> {
  const body = toB64Url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(body));
  return `${body}.${toB64Url(new Uint8Array(sig))}`;
}

/** Returns null for anything malformed, tampered with, or signed with a different secret. */
export async function decodeCursor(token: string, secret: string): Promise<CursorPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 2 || token.length > 2048) return null;
  const [body, sig] = parts as [string, string];
  const sigBytes = fromB64Url(sig);
  const bodyBytes = fromB64Url(body);
  if (!sigBytes || !bodyBytes) return null;
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), sigBytes, enc.encode(body));
  if (!valid) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(bodyBytes)) as Partial<CursorPayload>;
    if (
      p.v !== 1 ||
      !Number.isSafeInteger(p.s) ||
      typeof p.src !== "string" ||
      typeof p.ext !== "string" ||
      !Number.isSafeInteger(p.asOf) ||
      typeof p.f !== "string"
    ) {
      return null;
    }
    return p as CursorPayload;
  } catch {
    return null;
  }
}
