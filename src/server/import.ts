import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { HttpError } from "./http";
import { importImageUrl, type ImportRequest } from "@/domain/import";
import { mediaKey, type MediaData } from "@/domain/media";
import { defaultConfig } from "@/domain/types";

export type ImportResult = { id: string; created: boolean };

/**
 * Create a private, frozen `item` pile from mapped file rows, all in one transaction: the import record,
 * one `media_items` row per mapped row (source `import`, key `<importId>:<row>`), the pile and its item
 * keys, and a library revision bump. Retrying the same `importId` returns the same pile. Any failure
 * rolls everything back. Nothing about the rows is logged.
 */
export async function createImport(owner: string, input: ImportRequest): Promise<ImportResult> {
  return db().transaction(async (tx) => {
    const { rows: fresh } = await tx.query<{ id: string }>("INSERT INTO imports(id, account_id) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING RETURNING id", [input.importId, owner]);
    if (!fresh.length) {
      const { rows } = await tx.query<{ account_id: string }>("SELECT account_id FROM imports WHERE id = $1 FOR SHARE", [input.importId]);
      const { rows: piles } =
        rows[0]?.account_id === owner
          ? await tx.query<{ id: string }>("SELECT id FROM shelves WHERE account_id = $1 AND config->>'importId' = $2 ORDER BY created_at, id LIMIT 1", [owner, input.importId])
          : { rows: [] };
      if (!piles[0]) throw new HttpError(409, "import_conflict", "That import couldn't be saved. Try importing the file again.");
      return { id: piles[0].id, created: false };
    }

    const data: MediaData[] = input.rows.map((r) => {
      const subtitle = r.subtitle?.trim();
      const url = r.imageUrl?.trim() ? importImageUrl(r.imageUrl) : null;
      return {
        title: r.name.trim(),
        subtitle: subtitle ? [subtitle] : [],
        image: url ? { url, color: null, width: null, height: null } : null,
        artwork: null,
        releaseYear: null,
        genres: [],
        rating: null,
        ratingMax: 10,
        ratedAt: null,
        plays: 0,
        firstWatched: null,
        lastWatched: null,
        watchlisted: false,
        watchlistedAt: null,
        airedRegular: null,
        watchedRegular: null,
        show: null,
        seasonNumber: null,
        episodeNumber: null,
      };
    });
    const keys = data.map((_, i) => `${input.importId}:${i}`);
    const { rows: inserted } = await tx.query<{ id: string; external_key: string }>(
      `INSERT INTO media_items(account_id, source, unit, external_key, data)
       SELECT $1, 'import', 'item', u.key, u.data FROM unnest($2::text[], $3::jsonb[]) WITH ORDINALITY AS u(key, data, n) ORDER BY u.n
       RETURNING id, external_key`,
      [owner, keys, data.map((d) => JSON.stringify(d))],
    );
    const byKey = new Map(inserted.map((r) => [r.external_key, Number(r.id)]));
    const ids = keys.map((k) => byKey.get(k)!);

    const id = randomUUID();
    const config = defaultConfig({ unit: "item", importId: input.importId, membership: { mode: "frozen", bookIds: ids } });
    await tx.query("INSERT INTO shelves(id, account_id, name, question, config) VALUES ($1, $2, $3, $4, $5)", [id, owner, input.name.trim(), input.question.trim(), JSON.stringify(config)]);
    await tx.query("INSERT INTO entities(account_id, shelf_id, key, seed) SELECT $1, $2, k, NULL FROM unnest($3::text[]) AS k ON CONFLICT DO NOTHING", [owner, id, ids.map(mediaKey)]);
    await tx.query("UPDATE accounts SET library_revision = library_revision + 1 WHERE id = $1", [owner]);
    return { id, created: true };
  });
}
