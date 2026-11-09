import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { authenticateIngestToken, createIngestToken, listIngestTokens, revokeIngestToken } from "../src/db/ingest-tokens.js";
import { createTestDb, type TestDb } from "./helpers/db.js";

let t: TestDb;
const TOKEN = "device-token-synthetic-never-real";
const NOW = 2_000_000_000_000;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.dispose();
});
beforeEach(async () => {
  await t.db.prepare("DELETE FROM ingest_tokens").run();
});

describe("scoped ingest token store", () => {
  it("stores only a SHA-256 hash and lists safe metadata", async () => {
    await createIngestToken(t.db, "owner", "token-id-1", "apple_health", TOKEN, "iPhone Shortcut", NOW);
    const raw = JSON.stringify(await t.db.prepare("SELECT * FROM ingest_tokens").all());
    expect(raw).not.toContain(TOKEN);
    expect(await listIngestTokens(t.db, "owner")).toEqual([
      { tokenId: "token-id-1", source: "apple_health", label: "iPhone Shortcut", createdAt: NOW, lastUsedAt: null, revokedAt: null },
    ]);
    expect(JSON.stringify(await listIngestTokens(t.db, "owner"))).not.toContain("token_hash");
  });

  it("authenticates only for the matching source and records use", async () => {
    await createIngestToken(t.db, "owner", "token-id-1", "apple_health", TOKEN, "Phone", NOW);
    expect(await authenticateIngestToken(t.db, TOKEN, "apple_health", NOW + 100)).toBe("owner");
    expect(await authenticateIngestToken(t.db, TOKEN, "spotify", NOW + 200)).toBeNull();
    expect(await authenticateIngestToken(t.db, "wrong-token", "apple_health", NOW + 300)).toBeNull();
    expect(await t.db.prepare("SELECT last_used_at FROM ingest_tokens").first()).toEqual({ last_used_at: NOW + 100 });
  });

  it("revokes once and thereafter rejects the token", async () => {
    await createIngestToken(t.db, "owner", "token-id-1", "apple_health", TOKEN, "Phone", NOW);
    expect(await revokeIngestToken(t.db, "owner", "token-id-1", NOW + 1)).toBe(true);
    expect(await revokeIngestToken(t.db, "owner", "token-id-1", NOW + 2)).toBe(false);
    expect(await authenticateIngestToken(t.db, TOKEN, "apple_health", NOW + 3)).toBeNull();
    expect((await listIngestTokens(t.db, "owner"))[0]?.revokedAt).toBe(NOW + 1);
  });

  it("keeps tenant ownership in the token row", async () => {
    await createIngestToken(t.db, "owner", "token-id-1", "apple_health", TOKEN, "Phone", NOW);
    expect(await authenticateIngestToken(t.db, TOKEN, "apple_health", NOW + 1)).toBe("owner");
    expect(await listIngestTokens(t.db, "someone-else")).toEqual([]);
    expect(await revokeIngestToken(t.db, "someone-else", "token-id-1", NOW + 2)).toBe(false);
  });
});
