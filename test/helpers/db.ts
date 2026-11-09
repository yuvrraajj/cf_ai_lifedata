import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";

export interface TestDb {
  db: D1Database;
  dispose: () => Promise<void>;
}

/** Real D1 (workerd) with every migration applied, in memory. */
export async function createTestDb(): Promise<TestDb> {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: join(import.meta.dirname, "..", "wrangler.jsonc"),
    persist: false,
  });
  const db = proxy.env.DB;
  const dir = join(import.meta.dirname, "..", "..", "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(dir, file), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    for (const statement of sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
      await db.prepare(statement).run();
    }
  }
  return { db, dispose: () => proxy.dispose() };
}
