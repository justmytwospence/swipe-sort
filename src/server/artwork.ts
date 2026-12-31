import "server-only";
// Owner-only artwork. `/api/artwork/:id` resolves one of the signed-in owner's media rows to an artwork
// URL through its source, climbing to the parent (a season's or episode's show) while a row has none; it
// never accepts a URL from the browser. Trakt requires caching images, so bytes are fetched once per URL,
// validated, stored in the shared `artwork_cache` (capped at ARTWORK_CACHE_MAX_BYTES in total) and only
// then served, and only to owners of a row that points at that URL. Any failure is a 404 so the client
// falls back to the typeset cover.

import { sha256 } from "./crypto";
import { db } from "./db";
import { notFound, rateLimit } from "./http";
import { blockedIds, coverId } from "./shares";
import { serverSources } from "./sources";
import { outlineArt } from "./outlineArt";
import type { ItemDetails } from "@/domain/itemDetails";
import { safeImageUrl } from "@/domain/library";
import { UNITS, unitSpec, type SourceId } from "@/domain/registry";

export const ARTWORK_MAX_BYTES = 2 * 1024 * 1024;
/** Total bytes the shared cache may hold; past it, posters are served without being stored. */
export const ARTWORK_CACHE_MAX_BYTES = 200 * 1024 * 1024;
const ARTWORK_TIMEOUT_MS = 5_000;

/** Whether some source vouches for the URL: nothing else is ever fetched. */
const allowed = (url: string) => Object.values(serverSources).some((s) => s.artwork?.allowed(url));

/** RIFF....WEBP */
export function isWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(ascii(12, 16));
}

/** Fetch one image: no redirects, no credentials or API headers, 5 s, 2 MiB, WebP only. Null on any failure. */
async function fetchArtwork(url: string): Promise<Uint8Array | null> {
  if (!allowed(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ARTWORK_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: "GET", redirect: "error", signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer" });
    if (res.status !== 200 || !res.body) return null;
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > ARTWORK_MAX_BYTES) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > ARTWORK_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) (bytes.set(c, at), (at += c.byteLength));
    return isWebp(bytes) ? bytes : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Artwork sources for several of an owner's rows at once: each row's own, else its nearest ancestor's.
 * Server-side only: the URLs are never sent to a browser.
 */
export async function artworkUrls(owner: string, ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const parentOf = UNITS.map((u) => unitSpec(u).parent ?? null);
  /** Each item still without art, and the row to look on next: itself, then its parent, and so on. */
  let looking = new Map(ids.map((id) => [id, id]));
  // No chain has more links than there are units, unless the rows or units refer in a circle.
  for (let hop = 0; looking.size && hop < UNITS.length; hop++) {
    const { rows } = await db().query<{ id: string; source: SourceId; parent_id: string | null }>(
      `SELECT c.id, c.source, p.id AS parent_id FROM media_items c
         LEFT JOIN unnest($3::text[], $4::text[]) AS u(unit, parent) ON u.unit = c.unit
         LEFT JOIN media_items p ON p.account_id = c.account_id AND p.source = c.source AND p.unit = u.parent AND p.external_key = c.data->'show'->>'id'
        WHERE c.account_id = $1 AND c.id = ANY($2::bigint[])`,
      [owner, [...new Set(looking.values())], UNITS, parentOf],
    );
    const art = new Map<number, string>();
    for (const source of new Set(rows.map((r) => r.source))) {
      const found = await serverSources[source]?.artwork?.urls(owner, rows.filter((r) => r.source === source).map((r) => Number(r.id)));
      for (const [id, url] of found ?? []) art.set(id, url);
    }
    const parents = new Map(rows.flatMap((r) => (r.parent_id == null ? [] : [[Number(r.id), Number(r.parent_id)] as const])));
    const next = new Map<number, number>();
    for (const [id, row] of looking) {
      const url = art.get(row);
      const parent = parents.get(row);
      if (url) out.set(id, url);
      else if (parent != null) next.set(id, parent);
    }
    looking = next;
  }
  return out;
}

type PosterOptions = { cap?: number; cacheControl?: string; rateSubject: string };

/** Serve one validated poster URL from the shared cache, fetching and storing it on a miss. */
async function posterResponse(url: string, { cap = ARTWORK_CACHE_MAX_BYTES, cacheControl = "private, max-age=2592000, immutable", rateSubject }: PosterOptions): Promise<Response> {
  if (!allowed(url)) throw notFound();
  const hash = sha256(url);
  const { rows } = await db().query<{ content_type: string; bytes: Uint8Array }>("SELECT content_type, bytes FROM artwork_cache WHERE url_hash = $1", [hash]);
  let bytes: Uint8Array | null = rows[0]?.bytes ?? null;
  let type = rows[0]?.content_type ?? "image/webp";
  if (!bytes) {
    await rateLimit("read", rateSubject);
    const fetched = await fetchArtwork(url);
    if (!fetched) throw notFound();
    bytes = fetched;
    type = "image/webp";
    const { rows: used } = await db().query<{ total: string }>("SELECT coalesce(sum(octet_length(bytes)), 0)::text AS total FROM artwork_cache");
    if (Number(used[0]?.total ?? 0) + fetched.byteLength <= cap) {
      await db().query("INSERT INTO artwork_cache(url_hash, content_type, bytes) VALUES ($1, $2, $3) ON CONFLICT (url_hash) DO NOTHING", [hash, type, Buffer.from(fetched)]);
    }
  }
  const body = new Uint8Array(bytes);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Length": String(body.byteLength),
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}

/** GET /api/artwork/:id for the signed-in owner. */
export async function serveArtwork(owner: string, rawId: string, cap = ARTWORK_CACHE_MAX_BYTES): Promise<Response> {
  if (!/^\d{1,15}$/.test(rawId)) throw notFound();
  const id = Number(rawId);
  const url = (await artworkUrls(owner, [id])).get(id);
  if (url) return posterResponse(url, { cap, rateSubject: owner });
  // A pile saved from a template has copies of its creator's artwork. Like any published image they can
  // be taken down, so a browser keeps them for a day, not a month.
  const { rows } = await db().query<{ artwork: string | null; title: string; outline: ItemDetails["outline"] | null }>(
    "SELECT data->>'artwork' AS artwork, data->>'title' AS title, details->'outline' AS outline FROM media_items WHERE account_id = $1 AND id = $2 AND source = 'import'",
    [owner, id],
  );
  if (rows[0]?.outline && !rows[0].artwork) {
    await rateLimit("read", owner);
    return outlineArt(rows[0].title, rows[0].outline);
  }
  if (!rows[0]?.artwork || (await blockedIds([coverId(rows[0].artwork)])).size) throw notFound();
  return copiedArt(rows[0].artwork, { cap, rateSubject: owner, cacheControl: "private, max-age=86400" });
}

/**
 * Artwork a template published, for its page and the piles saved from it. Posters come from the cache.
 * Book covers are never fetched or stored here: the browser is sent to Hardcover for them, as it is on
 * a shared book pile.
 */
export async function copiedArt(url: string, options: PosterOptions & { cacheControl: string }): Promise<Response> {
  if (allowed(url)) return posterResponse(url, options);
  const cover = safeImageUrl(url);
  if (!cover) throw notFound();
  return new Response(null, { status: 302, headers: { Location: cover, "Cache-Control": options.cacheControl } });
}

/** A poster of a published snapshot, resolved server-side by `shares.ts`. Public and cacheable for a day. */
export const serveSharedPoster = (url: string, rateSubject: string, cap = ARTWORK_CACHE_MAX_BYTES): Promise<Response> =>
  posterResponse(url, { cap, rateSubject: `share:${rateSubject}`, cacheControl: "public, max-age=86400" });
