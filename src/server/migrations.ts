import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "./db";

const LOCK_ID = 726_100_431;

/** Apply pending `db/NNN_*.sql` files in order, each in its own transaction, under an advisory lock. */
export async function migrate(database: Database, dir = join(process.cwd(), "db"), log: (s: string) => void = () => {}): Promise<string[]> {
  const files = readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  const applied: string[] = [];
  await database.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);
    await tx.query("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await tx.query<{ version: string }>("SELECT version FROM schema_migrations")).rows.map((r) => r.version));
    for (const f of files) {
      if (done.has(f)) continue;
      log(`applying ${f}`);
      for (const stmt of splitSql(readFileSync(join(dir, f), "utf8"))) await tx.query(stmt);
      await tx.query("INSERT INTO schema_migrations(version) VALUES ($1)", [f]);
      applied.push(f);
    }
  });
  return applied;
}

function splitSql(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}
