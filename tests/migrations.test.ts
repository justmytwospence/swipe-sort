// 009 opens media_items.source and .unit to any slug without touching the rows already there.
import { expect, it } from "vitest";
import { migrate } from "@/server/migrations";
import { dbThrough, seedAccount } from "./support";

it("009 keeps existing media rows, takes a new source and unit, and still rejects malformed ones", async () => {
  const database = await dbThrough(8);
  const owner = await seedAccount(database, { books: [] });
  const insert = (source: string, unit: string, key = "1") =>
    database.query("INSERT INTO media_items(account_id, source, unit, external_key, data) VALUES ($1, $2, $3, $4, $5)", [owner, source, unit, key, JSON.stringify({ title: key })]);
  const rows = async () => (await database.query("SELECT id, account_id, source, unit, external_key, data, removed_at, updated_at FROM media_items ORDER BY id")).rows;
  await insert("trakt", "movie");
  await insert("trakt", "season", "7:1");
  await insert("import", "item", "f:0");
  await expect(insert("lastfm", "album")).rejects.toThrow(/media_items_(source|unit)_check/);
  const before = await rows();

  expect(await migrate(database)).toContain("009_open_media_source_unit.sql");
  expect(await rows()).toEqual(before);

  await insert("lastfm", "album");
  await insert("a", `b${"-_0".repeat(10)}1`);
  expect(await rows()).toHaveLength(before.length + 2);
  for (const bad of ["", "Trakt", "9lives", "-a", "last fm", "é", "a\nb", `a${"b".repeat(32)}`]) {
    await expect(insert(bad, "movie", "bad")).rejects.toThrow("media_items_source_check");
    await expect(insert("trakt", bad, "bad")).rejects.toThrow("media_items_unit_check");
  }
});
