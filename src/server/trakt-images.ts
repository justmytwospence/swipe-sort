import "server-only";
// Owner-only Trakt artwork. `/api/artwork/:id` resolves one of the signed-in owner's media rows to
// its stored artwork URL (seasons and episodes fall back to their show's poster); it never accepts a
// URL from the browser. Trakt requires caching images, so bytes are fetched once per URL, validated,
// stored in the shared `artwork_cache` (capped at ARTWORK_CACHE_MAX_BYTES in total) and only then
// served, and only to owners of a row that points at that URL. Any failure is a 404 so the client
// falls back to the typeset cover.

import { getConfig, type Config } from "./config";
import { sha256 } from "./crypto";
import { db } from "./db";
import { notFound, rateLimit } from "./http";

export const ARTWORK_HOST = "walter-r2.trakt.tv";
export const ARTWORK_MAX_BYTES = 2 * 1024 * 1024;
/** Total bytes the shared cache may hold; past it, posters are served without being stored. */
export const ARTWORK_CACHE_MAX_BYTES = 200 * 1024 * 1024;
const ARTWORK_TIMEOUT_MS = 5_000;

/**
 * Only Trakt's documented image CDN paths over HTTPS. Under the development test guard (and only
 * there) the loopback Trakt stub's `/images/` path is allowed too.
 */
export function artworkAllowed(url: string, cfg: Config = getConfig()): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password || u.search || u.hash) return false;
  if (u.protocol === "https:" && !u.port) {
    if (u.hostname === ARTWORK_HOST && u.pathname.startsWith("/images/")) return true;
    if (u.hostname === "media.trakt.tv" && /^\/(movies|shows|seasons)\/\d+\/medium\/poster\.webp$/.test(u.pathname)) return true;
  }
  if (cfg.traktApi.insecure) {
    const stub = new URL(cfg.traktApi.api);
    if (u.origin === stub.origin && u.pathname.startsWith("/images/")) return true;
  }
  return false;
}

/** RIFF....WEBP */
export function isWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(ascii(12, 16));
}

/** Fetch one image: no redirects, no credentials or API headers, 5 s, 2 MiB, WebP only. Null on any failure. */
export async function fetchArtwork(url: string): Promise<Uint8Array | null> {
  if (!artworkAllowed(url)) return null;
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

/** The artwork URL for an owned Trakt row, falling back to the show's poster for seasons and episodes. */
async function artworkFor(owner: string, id: number): Promise<string | null> {
  const { rows } = await db().query<{ unit: string; data: { artwork?: string | null; show?: { id?: number } | null } }>(
    "SELECT unit, data FROM media_items WHERE account_id = $1 AND id = $2 AND source = 'trakt'",
    [owner, id],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.data.artwork) return row.data.artwork;
  const showId = row.data.show?.id;
  if ((row.unit === "season" || row.unit === "episode") && Number.isSafeInteger(showId)) {
    const { rows: show } = await db().query<{ artwork: string | null }>(
      "SELECT data->>'artwork' AS artwork FROM media_items WHERE account_id = $1 AND source = 'trakt' AND unit = 'show' AND external_key = $2",
      [owner, String(showId)],
    );
    return show[0]?.artwork ?? null;
  }
  return null;
}

/**
 * Artwork sources for several of an owner's Trakt rows at once, with the same show-poster fallback as
 * `artworkFor`. Only URLs the image allowlist accepts are returned. Server-side only: the sources
 * are never sent to a browser.
 */
export async function artworkUrls(owner: string, ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!ids.length) return out;
  const { rows } = await db().query<{ id: number; unit: string; artwork: string | null; show_id: string | null }>(
    "SELECT id, unit, data->>'artwork' AS artwork, data->'show'->>'id' AS show_id FROM media_items WHERE account_id = $1 AND source = 'trakt' AND id = ANY($2::bigint[])",
    [owner, ids],
  );
  const showIds = [...new Set(rows.filter((r) => !r.artwork && (r.unit === "season" || r.unit === "episode") && r.show_id && /^\d{1,15}$/.test(r.show_id)).map((r) => r.show_id!))];
  const shows = new Map<string, string>();
  if (showIds.length) {
    const { rows: s } = await db().query<{ key: string; artwork: string | null }>(
      "SELECT external_key AS key, data->>'artwork' AS artwork FROM media_items WHERE account_id = $1 AND source = 'trakt' AND unit = 'show' AND external_key = ANY($2::text[])",
      [owner, showIds],
    );
    for (const r of s) if (r.artwork) shows.set(r.key, r.artwork);
  }
  for (const r of rows) {
    const url = r.artwork ?? (r.show_id ? shows.get(r.show_id) : null) ?? null;
    if (url && artworkAllowed(url)) out.set(Number(r.id), url);
  }
  return out;
}

type PosterOptions = { cap?: number; cacheControl?: string; rateSubject: string };

/** Serve one validated poster URL from the shared cache, fetching and storing it on a miss. */
async function posterResponse(url: string, { cap = ARTWORK_CACHE_MAX_BYTES, cacheControl = "private, max-age=2592000, immutable", rateSubject }: PosterOptions): Promise<Response> {
  if (!artworkAllowed(url)) throw notFound();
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
  const url = await artworkFor(owner, Number(rawId));
  if (!url) throw notFound();
  return posterResponse(url, { cap, rateSubject: owner });
}

/** A poster of a published snapshot, resolved server-side by `shares.ts`. Public and cacheable for a day. */
export const serveSharedPoster = (url: string, rateSubject: string, cap = ARTWORK_CACHE_MAX_BYTES): Promise<Response> =>
  posterResponse(url, { cap, rateSubject: `share:${rateSubject}`, cacheControl: "public, max-age=86400" });
