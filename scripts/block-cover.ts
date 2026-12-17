// `pnpm tsx scripts/block-cover.ts <image-url> [reason]` — blocks a cover image on every shared page.
import { createHash } from "node:crypto";
import { pgDatabase } from "../src/server/db";

const url = process.argv[2];
if (!url) {
  console.error("Usage: pnpm tsx scripts/block-cover.ts <image-url>");
  process.exit(1);
}
const conn = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!conn) {
  console.error("Set DATABASE_URL_UNPOOLED (or DATABASE_URL) to the database to update.");
  process.exit(1);
}
// Must match coverId() in src/server/shares.ts: sha256(`cover:${url}`) as base64url, first 32 chars.
const imageId = createHash("sha256").update(`cover:${url}`).digest("base64url").slice(0, 32);
const database = pgDatabase(conn);
try {
  await database.query("INSERT INTO cover_blocks(image_id, reason) VALUES ($1, $2) ON CONFLICT DO NOTHING", [imageId, process.argv[3] ?? "takedown"]);
  console.log(`Blocked ${imageId} (${url}).`);
  console.log("done");
} finally {
  await database.end?.();
}
