import "server-only";
import { db, type Queryable } from "./db";
import { getConfig } from "./config";
import { randomToken, sha256 } from "./crypto";
import { HttpError, notFound } from "./http";
import { projection, shelfContext, shelfRow } from "./shelves";
import type { AnyPublicShelf, PublicEntry, PublicMediaEntry, PublicMediaShelf, PublicShelf, ShareOptions, Tier, Unit } from "@/domain/types";
import { TIERS, UNITS } from "@/domain/types";
import { isMedia, unitOf, type MediaItem } from "@/domain/media";
import { artworkUrls, serveSharedPoster } from "./artwork";

export const coverId = (url: string) => sha256(`cover:${url}`).slice(0, 32);

/** Build the exact public payload: an allowlist of catalog fields plus SwipeSort ranks and declared tiers. */
export type Built = {
  payload: AnyPublicShelf;
  digest: string;
  revision: number;
  omitted: { nonPublic: number; unplaced: number; excluded: number };
  /** Server only: public poster image id to its source's artwork URL. Stored with the share, never returned to a browser. */
  sources: Record<string, string>;
  /** Owner preview only: public poster image id to the owner's own `/api/artwork/:id`. Never stored. */
  previewArt: Record<string, string>;
};

export async function buildPublic(owner: string, shelfId: string, options: ShareOptions): Promise<Built> {
  const ctx = await shelfContext(owner, shelfId);
  if (ctx.unit !== "book") return buildPublicMedia(owner, ctx, options);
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
  return { payload, digest, revision: ctx.shelf.revision, omitted: { nonPublic, unplaced: p.unplaced.length, excluded: ctx.state.excluded.size }, sources: {}, previewArt: {} };
}

/**
 * The allowlist for movie, TV and imported piles, per unit: movie and show give title and year;
 * season and episode give the show name and numbers; an imported item gives its title and subtitle
 * lines; an album and a track give their title and artist. Posters (from a service only) are opaque image ids; imported images are hotlinks chosen by the
 * importer and are never published. Any other unit gives what a movie does. Watch dates, plays, ratings, watchlist state and ids stay out.
 */
function mediaEntry(item: MediaItem, rank: number | null, tier: Tier | null, imageId: string | null): PublicMediaEntry {
  const base = { rank, tier, title: item.title };
  const poster = { poster: imageId ? { imageId } : null };
  switch (item.unit) {
    case "season":
      return { ...base, show: item.show?.name ?? item.title, season: item.seasonNumber, ...poster };
    case "episode":
      return { ...base, show: item.show?.name ?? "", season: item.seasonNumber, episode: item.episodeNumber, ...poster };
    case "item":
      return { ...base, subtitle: item.subtitle.slice(0, 4) };
    case "album":
    case "track":
      return { ...base, show: item.show?.name ?? "" };
    default:
      return { ...base, year: item.releaseYear, ...poster };
  }
}

async function buildPublicMedia(owner: string, ctx: Awaited<ReturnType<typeof shelfContext>>, options: ShareOptions): Promise<Built> {
  const p = await projection(ctx);
  const byKey = new Map(ctx.entities.map((e) => [e.key, e]));
  const itemsById = new Map(ctx.items.filter(isMedia).map((i) => [i.id, i]));
  const itemOf = (key: string) => itemsById.get(byKey.get(key)!.bookIds[0]);
  const allowed = (key: string) => byKey.has(key) && !!itemOf(key);
  const order = options.scope.kind === "tiers" ? [] : p.order.filter(allowed).slice(0, options.scope.kind === "top" ? options.scope.n : undefined);
  const placed: [string, Tier | null, number | null][] =
    options.scope.kind === "tiers"
      ? TIERS.flatMap((t) => ctx.state.tierOrder.filter((k) => ctx.state.tiers.get(k) === t && ctx.active.includes(k) && allowed(k)).map((k): [string, Tier | null, number | null] => [k, t, null]))
      : order.map((k, i): [string, Tier | null, number | null] => [k, null, i + 1]);
  const urls = await artworkUrls(owner, placed.map(([k]) => itemOf(k)!.id));
  const sources: Record<string, string> = {};
  const previewArt: Record<string, string> = {};
  const entries = placed.map(([k, tier, rank]) => {
    const item = itemOf(k)!;
    const url = urls.get(item.id);
    const imageId = url ? coverId(url) : null;
    if (url && imageId) {
      sources[imageId] = url;
      previewArt[imageId] ??= `/api/artwork/${item.id}`;
    }
    return mediaEntry(item, rank, tier, imageId);
  });
  const payload: PublicMediaShelf = {
    title: options.title,
    question: options.showQuestion ? ctx.shelf.question : null,
    scope: options.scope,
    unit: ctx.unit as Exclude<Unit, "book">,
    entries,
    publishedAt: new Date().toISOString(),
  };
  const digest = sha256(JSON.stringify({ ...payload, publishedAt: null, revision: ctx.shelf.revision, lib: ctx.libraryRevision }));
  return { payload, digest, revision: ctx.shelf.revision, omitted: { nonPublic: 0, unplaced: p.unplaced.length, excluded: ctx.state.excluded.size }, sources, previewArt };
}

export function publishingEnabled(): boolean {
  return !!getConfig().takedownEmail;
}

const sourcesJson = (b: Built) => (Object.keys(b.sources).length ? JSON.stringify(b.sources) : null);

export async function publish(owner: string, shelfId: string, options: ShareOptions, previewDigest: string, replaceLink: boolean): Promise<{ url: string | null; publishedAt: string }> {
  if (!publishingEnabled()) throw new HttpError(403, "publishing_disabled", "Sharing is not available until a copyright contact is configured.");
  const built = await buildPublic(owner, shelfId, options);
  if (built.digest !== previewDigest) throw new HttpError(409, "stale_preview", "The pile changed since you previewed it. Review the preview again.");
  const { rows } = await db().query<{ digest: string }>("SELECT digest FROM shares WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId]);
  const cfg = getConfig();
  if (rows[0] && !replaceLink) {
    await db().query("UPDATE shares SET options = $3, payload = $4, artwork = $5, published_at = now() WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId, JSON.stringify(options), JSON.stringify(built.payload), sourcesJson(built)]);
    return { url: null, publishedAt: built.payload.publishedAt };
  }
  const token = randomToken(32);
  await db().query(
    `INSERT INTO shares(account_id, shelf_id, digest, options, payload, artwork, published_at) VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (shelf_id) DO UPDATE SET digest = EXCLUDED.digest, options = EXCLUDED.options, payload = EXCLUDED.payload, artwork = EXCLUDED.artwork, published_at = now()`,
    [owner, shelfId, sha256(token), JSON.stringify(options), JSON.stringify(built.payload), sourcesJson(built)],
  );
  return { url: `${cfg.origin}/share/${token}`, publishedAt: built.payload.publishedAt };
}

export async function revoke(owner: string, shelfId: string): Promise<void> {
  await shelfRow(owner, shelfId); // 404 for another reader's (or an unknown) shelf, like every other shelf route
  await db().query("DELETE FROM shares WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId]);
}

const SHARE_TOKEN = /^[A-Za-z0-9_-]{40,64}$/;

/** The image ids among `ids` that an operator has blocked. */
export async function blockedIds(ids: string[], q: Queryable = db()): Promise<Set<string>> {
  if (!ids.length) return new Set();
  return new Set((await q.query<{ image_id: string }>("SELECT image_id FROM cover_blocks WHERE image_id = ANY($1::text[])", [ids])).rows.map((r) => r.image_id));
}

/** Public lookup for any unit. Unknown, revoked and deleted links are indistinguishable. Blocked covers and posters are dropped at render. */
export async function publicSnapshot(token: string): Promise<AnyPublicShelf | null> {
  if (!SHARE_TOKEN.test(token)) return null;
  const { rows } = await db().query<{ payload: AnyPublicShelf }>("SELECT payload FROM shares WHERE digest = $1", [sha256(token)]);
  if (!rows[0]) return null;
  const payload = rows[0].payload;
  // A unit this server doesn't have (any more) can't be shown, or credited to its source.
  if (payload.unit && !UNITS.includes(payload.unit)) return null;
  if (payload.unit) {
    const blocked = await blockedIds([...new Set(payload.entries.flatMap((e) => (e.poster ? [e.poster.imageId] : [])))]);
    return { ...payload, entries: payload.entries.map((e) => (e.poster && blocked.has(e.poster.imageId) ? { ...e, poster: null } : e)) };
  }
  const blocked = await blockedIds([...new Set(payload.entries.flatMap((e) => e.covers.map((c) => c.imageId)))]);
  return { ...payload, entries: payload.entries.map((e) => ({ ...e, covers: e.covers.filter((c) => !blocked.has(c.imageId)) })) };
}

/** Book-typed view of `publicSnapshot`, as before sharing covered other units. */
export const publicShelf = publicSnapshot as (token: string) => Promise<PublicShelf | null>;

/**
 * GET /api/share/:token/artwork/:entry. Serves a poster only if that image id belongs to an entry of
 * this link's published snapshot, is not blocked, and has a stored source; the URL comes from the
 * snapshot's private record and never from the request. Everything else is the same 404.
 */
export async function sharedPoster(token: string, imageId: string): Promise<Response> {
  if (!SHARE_TOKEN.test(token) || !/^[A-Za-z0-9_-]{32}$/.test(imageId)) throw notFound();
  const digest = sha256(token);
  const { rows } = await db().query<{ payload: AnyPublicShelf; artwork: Record<string, string> | null }>("SELECT payload, artwork FROM shares WHERE digest = $1", [digest]);
  const row = rows[0];
  const url = row?.artwork && Object.hasOwn(row.artwork, imageId) ? row.artwork[imageId] : null;
  if (!row || !url || !(row.payload.entries as (PublicEntry | PublicMediaEntry)[]).some((e) => !("covers" in e) && e.poster?.imageId === imageId)) throw notFound();
  if ((await blockedIds([imageId])).size) throw notFound();
  return serveSharedPoster(url, digest);
}

export async function ownerShare(owner: string, shelfId: string) {
  const { rows } = await db().query<{ published_at: string; options: ShareOptions }>("SELECT published_at, options FROM shares WHERE account_id = $1 AND shelf_id = $2", [owner, shelfId]);
  if (!rows[0]) return null;
  return { publishedAt: new Date(rows[0].published_at).toISOString(), options: rows[0].options };
}

export { notFound };
