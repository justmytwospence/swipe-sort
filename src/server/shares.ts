import "server-only";
import { db } from "./db";
import { getConfig } from "./config";
import { randomToken, sha256 } from "./crypto";
import { HttpError, notFound } from "./http";
import { projection, shelfContext, shelfRow } from "./shelves";
import type { PublicEntry, PublicShelf, ShareOptions, Tier } from "@/domain/types";
import { TIERS } from "@/domain/types";
import { unitOf } from "@/domain/media";

export const coverId = (url: string) => sha256(`cover:${url}`).slice(0, 32);

/** Build the exact public payload: an allowlist of catalog fields plus SwipeSort ranks and declared tiers. */
export async function buildPublic(owner: string, shelfId: string, options: ShareOptions): Promise<{ payload: PublicShelf; digest: string; revision: number; omitted: { nonPublic: number; unplaced: number; excluded: number } }> {
  // Only book piles publish: movie, TV and imported piles have no public artwork or privacy rules yet.
  if (unitOf((await shelfRow(owner, shelfId)).config) !== "book") throw new HttpError(422, "share_unsupported", "Only book piles can be shared for now.");
  const ctx = await shelfContext(owner, shelfId);
  const p = await projection(ctx);
  const byKey = new Map(ctx.entities.map((e) => [e.key, e]));
  const booksById = new Map(ctx.books.map((b) => [b.id, b]));
  const isPublic = (key: string) => byKey.get(key)!.bookIds.every((id) => booksById.get(id)?.privacy === 1);
  let nonPublic = 0;
  const allowed = (key: string) => {
    if (!byKey.has(key)) return false;
    if (!options.includeNonPublic && !isPublic(key)) {
      nonPublic++;
      return false;
    }
    return true;
  };
  const entry = (key: string, rank: number | null, tier: Tier | null): PublicEntry => {
    const e = byKey.get(key)!;
    const covers = e.covers.filter((c): c is NonNullable<typeof c> => !!c).slice(0, 3).map((c) => ({ url: c.url, imageId: coverId(c.url) }));
    return { rank, tier, title: e.name, authors: e.authors.slice(0, 3), covers, members: e.bookIds.length };
  };
  let entries: PublicEntry[] = [];
  if (options.scope.kind === "tiers") {
    for (const t of TIERS) for (const k of ctx.state.tierOrder) if (ctx.state.tiers.get(k) === t && ctx.active.includes(k) && allowed(k)) entries.push(entry(k, null, t));
  } else {
    const order = p.order.filter(allowed);
    const limit = options.scope.kind === "top" ? options.scope.n : order.length;
    entries = order.slice(0, limit).map((k, i) => entry(k, i + 1, null));
  }
  const payload: PublicShelf = {
    title: options.title,
    question: options.showQuestion ? ctx.shelf.question : null,
    scope: options.scope,
    entries,
    publishedAt: new Date().toISOString(),
  };
  const digest = sha256(JSON.stringify({ ...payload, publishedAt: null, revision: ctx.shelf.revision, lib: ctx.libraryRevision }));
  return { payload, digest, revision: ctx.shelf.revision, omitted: { nonPublic, unplaced: p.unplaced.length, excluded: ctx.state.excluded.size } };
}

export function publishingEnabled(): boolean {
  return !!getConfig().takedownEmail;
}

export async function publish(owner: string, shelfId: string, options: ShareOptions, previewDigest: string, replaceLink: boolean): Promise<{ url: string | null; publishedAt: string }> {
  if (!publishingEnabled()) throw new HttpError(403, "publishing_disabled", "Sharing is not available until a copyright contact is configured.");
  const built = await buildPublic(owner, shelfId, options);
  if (built.digest !== previewDigest) throw new HttpError(409, "stale_preview", "The pile changed since you previewed it. Review the preview again.");
  const { rows } = await db().query<{ digest: string }>("SELECT digest FROM shares WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId]);
  const cfg = getConfig();
  if (rows[0] && !replaceLink) {
    await db().query("UPDATE shares SET options = $3, payload = $4, published_at = now() WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId, JSON.stringify(options), JSON.stringify(built.payload)]);
    return { url: null, publishedAt: built.payload.publishedAt };
  }
  const token = randomToken(32);
  await db().query(
    `INSERT INTO shares(account_id, shelf_id, digest, options, payload, published_at) VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (shelf_id) DO UPDATE SET digest = EXCLUDED.digest, options = EXCLUDED.options, payload = EXCLUDED.payload, published_at = now()`,
    [owner, shelfId, sha256(token), JSON.stringify(options), JSON.stringify(built.payload)],
  );
  return { url: `${cfg.origin}/share/${token}`, publishedAt: built.payload.publishedAt };
}

export async function revoke(owner: string, shelfId: string): Promise<void> {
  await shelfRow(owner, shelfId); // 404 for another reader's (or an unknown) shelf, like every other shelf route
  await db().query("DELETE FROM shares WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId]);
}

/** Public lookup. Unknown, revoked and deleted links are indistinguishable. Blocked covers are dropped at render. */
export async function publicShelf(token: string): Promise<PublicShelf | null> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  const { rows } = await db().query<{ payload: PublicShelf }>("SELECT payload FROM shares WHERE digest = $1", [sha256(token)]);
  if (!rows[0]) return null;
  const payload = rows[0].payload;
  const ids = [...new Set(payload.entries.flatMap((e) => e.covers.map((c) => c.imageId)))];
  const blocked = new Set(ids.length ? (await db().query<{ image_id: string }>("SELECT image_id FROM cover_blocks WHERE image_id = ANY($1::text[])", [ids])).rows.map((r) => r.image_id) : []);
  return { ...payload, entries: payload.entries.map((e) => ({ ...e, covers: e.covers.filter((c) => !blocked.has(c.imageId)) })) };
}

export async function ownerShare(owner: string, shelfId: string) {
  const { rows } = await db().query<{ published_at: string; options: ShareOptions }>("SELECT published_at, options FROM shares WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId]);
  if (!rows[0]) return null;
  return { publishedAt: new Date(rows[0].published_at).toISOString(), options: rows[0].options };
}

export { notFound };
