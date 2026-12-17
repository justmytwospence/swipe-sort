// `pnpm db:migrate` — applies pending migrations using DATABASE_URL_UNPOOLED (falls back to DATABASE_URL).
import { pgDatabase } from "../src/server/db";
import { migrate } from "../src/server/migrations";

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL_UNPOOLED (or DATABASE_URL) to the database to migrate.");
  process.exit(1);
}
const database = pgDatabase(url);
try {
  const applied = await migrate(database, undefined, (s) => console.log(s));
  console.log(applied.length ? `Applied ${applied.length} migration(s).` : "Database is up to date.");
} finally {
  await database.end?.();
}
