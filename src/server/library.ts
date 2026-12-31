import "server-only";
import { db, type Queryable } from "./db";
import { effective, type BaseBook } from "@/domain/library";
import { Overrides, type Book, type ListRef } from "@/domain/types";
import { MediaData, mediaKey, type MediaDataInput, type MediaItem, type MediaSource, type MediaUnit, type ScreenUnit } from "@/domain/media";
import type { ItemDetails } from "@/domain/itemDetails";
import { sha256 } from "./crypto";
import { HttpError, notFound } from "./http";

type LibraryRow = { book_id: number; data: BaseBook; lists: number[]; overrides: Overrides | null; removed_at: string | null; revision: number };

export async function loadBooks(owner: string, q: Queryable = db(), opts: { includeRemoved?: boolean } = {}): Promise<Book[]> {
  const { rows } = await q.query<LibraryRow>(
    `SELECT book_id, data, lists, overrides, removed_at, revision FROM library WHERE account_id = $1 ${opts.includeRemoved === false ? "AND removed_at IS NULL" : ""} ORDER BY book_id`,
    [owner],
  );
  return rows.map((r) => effective(r.data, r.overrides, (r.lists ?? []).map(Number), r.removed_at != null));
}

export async function loadLists(owner: string, q: Queryable = db()): Promise<ListRef[]> {
  const { rows } = await q.query<{ list_id: number; name: string; books_count: number }>("SELECT list_id, name, books_count FROM lists WHERE account_id = $1 ORDER BY name", [owner]);
  return rows.map((r) => ({ id: Number(r.list_id), name: r.name, booksCount: r.books_count }));
}

export async function libraryPage(owner: string, offset: number, limit: number) {
  const { rows } = await db().query<LibraryRow & { revision: number }>(
    "SELECT book_id, data, lists, overrides, removed_at, revision FROM library WHERE account_id = $1 ORDER BY book_id OFFSET $2 LIMIT $3",
    [owner, offset, limit + 1],
  );
  const more = rows.length > limit;
  const books = rows.slice(0, limit).map((r) => ({ ...effective(r.data, r.overrides, (r.lists ?? []).map(Number), r.removed_at != null), revision: r.revision }));
  return { books, next: more ? offset + limit : null };
}

// ---------------------------------------------------------------------------
// Media (movies, TV, imported items): separate from the Hardcover `library` table
// ---------------------------------------------------------------------------

type MediaRow = { id: string | number; unit: MediaUnit; source: MediaSource; external_key: string; data: MediaData; details?: ItemDetails | null; removed_at: string | null };

/** Browser-safe item: provider artwork (or a template's copy of it) becomes the owner-only `/api/artwork/:id`, never the CDN URL. */
export function toMediaItem(r: MediaRow): MediaItem {
  const id = Number(r.id);
  const { artwork, ...data } = MediaData.parse(r.data);
  const own = (query = "") => ({ url: `/api/artwork/${id}${query}`, color: null, width: null, height: null });
  const { originalUrl, outline } = r.details ?? {};
  // A drawing says its title, so it is another image when either changes.
  const image = artwork ? own() : r.source !== "import" ? null : (data.image ?? (outline ? own(`?v=${sha256(JSON.stringify([data.title, outline])).slice(0, 12)}`) : null));
  return { ...data, image, id, unit: r.unit, source: r.source, importId: r.source === "import" ? r.external_key.split(":")[0] : null, ...(originalUrl ? { originalUrl } : {}), removed: r.removed_at != null };
}

const MEDIA_COLS = "id, unit, source, external_key, data, details, removed_at";

/** An owner's items of one unit (removed ones included, flagged), optionally one import's rows only. */
export async function loadMedia(owner: string, unit: MediaUnit, q: Queryable = db(), importId?: string | null): Promise<MediaItem[]> {
  const { rows } = importId
    ? await q.query<MediaRow>(`SELECT ${MEDIA_COLS} FROM media_items WHERE account_id = $1 AND unit = $2 AND source = 'import' AND external_key LIKE $3 ORDER BY id`, [owner, unit, `${importId}:%`])
    : await q.query<MediaRow>(`SELECT ${MEDIA_COLS} FROM media_items WHERE account_id = $1 AND unit = $2 ORDER BY id`, [owner, unit]);
  return rows.map(toMediaItem);
}

/** `/api/library?unit=` paging: same offset/limit convention as books, ordered by local id. */
export async function mediaPage(owner: string, unit: MediaUnit, offset: number, limit: number, importId?: string | null): Promise<{ items: MediaItem[]; next: number | null }> {
  const { rows } = importId
    ? await db().query<MediaRow>(`SELECT ${MEDIA_COLS} FROM media_items WHERE account_id = $1 AND unit = $2 AND source = 'import' AND external_key LIKE $3 ORDER BY id OFFSET $4 LIMIT $5`, [
        owner,
        unit,
        `${importId}:%`,
        offset,
        limit + 1,
      ])
    : await db().query<MediaRow>(`SELECT ${MEDIA_COLS} FROM media_items WHERE account_id = $1 AND unit = $2 ORDER BY id OFFSET $3 LIMIT $4`, [owner, unit, offset, limit + 1]);
  return { items: rows.slice(0, limit).map(toMediaItem), next: rows.length > limit ? offset + limit : null };
}

export type MediaUpsert = { externalKey: string; data: MediaDataInput };
export type PromoteResult = { ids: Map<string, number>; removed: number[]; libraryRevision: number };

/**
 * Replace one provider source+unit snapshot inside the caller's transaction. Rows are matched by
 * (owner, source, unit, external key) so a returning title keeps its local id (and its pile evidence);
 * rows of the same source and unit missing from `rows` are soft-removed. Other units, other sources,
 * file imports and books are never touched. Bumps the library revision and drops saved rounds whose
 * current prompt shows a removed item. Throws (rolling back the caller) on any invalid row.
 */
export async function promoteMedia(tx: Queryable, owner: string, source: Exclude<MediaSource, "import">, unit: ScreenUnit, rows: MediaUpsert[]): Promise<PromoteResult> {
  const seen = new Map<string, MediaData>();
  for (const r of rows) {
    if (typeof r.externalKey !== "string" || !r.externalKey || r.externalKey.length > 200) throw new Error("promoteMedia: invalid external key");
    seen.set(r.externalKey, MediaData.parse(r.data));
  }
  const keys = [...seen.keys()];
  const ids = new Map<string, number>();
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const { rows: out } = await tx.query<{ id: string; external_key: string }>(
      `INSERT INTO media_items(account_id, source, unit, external_key, data, removed_at, updated_at)
       SELECT $1, $2, $3, u.key, u.data, NULL, now() FROM unnest($4::text[], $5::jsonb[]) AS u(key, data)
       ON CONFLICT (account_id, source, unit, external_key) DO UPDATE SET data = EXCLUDED.data, removed_at = NULL, updated_at = now()
       RETURNING id, external_key`,
      [owner, source, unit, chunk, chunk.map((k) => JSON.stringify(seen.get(k)))],
    );
    for (const r of out) ids.set(r.external_key, Number(r.id));
  }
  const { rows: gone } = await tx.query<{ id: string }>(
    `UPDATE media_items SET removed_at = now(), updated_at = now()
     WHERE account_id = $1 AND source = $2 AND unit = $3 AND removed_at IS NULL AND NOT (external_key = ANY($4::text[])) RETURNING id`,
    [owner, source, unit, keys],
  );
  const removed = gone.map((r) => Number(r.id));
  if (removed.length) {
    const removedKeys = removed.map(mediaKey);
    await tx.query("DELETE FROM rounds WHERE account_id = $1 AND (data->'prompt'->>'a' = ANY($2::text[]) OR data->'prompt'->>'b' = ANY($2::text[]))", [owner, removedKeys]);
  }
  const { rows: acct } = await tx.query<{ library_revision: number }>("UPDATE accounts SET library_revision = library_revision + 1 WHERE id = $1 RETURNING library_revision", [owner]);
  return { ids, removed, libraryRevision: acct[0]?.library_revision ?? 0 };
}

/** Delete an import's rows once no pile refers to it. The caller holds the import row lock. */
export async function removeImportIfUnused(tx: Queryable, owner: string, importId: string): Promise<boolean> {
  const { rows } = await tx.query("SELECT 1 FROM shelves WHERE account_id = $1 AND config->>'importId' = $2 LIMIT 1", [owner, importId]);
  if (rows.length) return false;
  await tx.query("DELETE FROM media_items WHERE account_id = $1 AND source = 'import' AND external_key LIKE $2", [owner, `${importId}:%`]);
  await tx.query("DELETE FROM imports WHERE account_id = $1 AND id = $2", [owner, importId]);
  await tx.query("UPDATE accounts SET library_revision = library_revision + 1 WHERE id = $1", [owner]);
  return true;
}

/** Local corrections (form, fiction/nonfiction, labels). `null` fields fall back to Hardcover's value. */
export async function setOverrides(owner: string, bookIds: number[], patch: { form?: string | null; classification?: string | null; labels?: string[] | null }, expectedRevision?: number) {
  return db().transaction(async (tx) => {
    const { rows } = await tx.query<{ book_id: number; overrides: Overrides | null; revision: number }>(
      "SELECT book_id, overrides, revision FROM library WHERE account_id = $1 AND book_id = ANY($2::bigint[]) FOR UPDATE",
      [owner, bookIds],
    );
    if (rows.length !== new Set(bookIds).size) throw notFound();
    if (expectedRevision != null && bookIds.length === 1 && rows[0].revision !== expectedRevision) throw new HttpError(409, "conflict", "This book changed elsewhere. Reload and try again.");
    for (const r of rows) {
      const next: Record<string, unknown> = { ...(r.overrides ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (v === null) delete next[k];
        else next[k] = v;
      }
      const parsed = Overrides.parse(next);
      await tx.query("UPDATE library SET overrides = $3, revision = revision + 1, updated_at = now() WHERE account_id = $1 AND book_id = $2", [
        owner,
        r.book_id,
        Object.keys(parsed).length ? parsed : null,
      ]);
    }
    await tx.query("UPDATE accounts SET library_revision = library_revision + 1 WHERE id = $1", [owner]);
    return { updated: rows.length };
  });
}
