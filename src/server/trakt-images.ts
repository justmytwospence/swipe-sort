import "server-only";
// Which Trakt images may be stored and fetched, and where a row's is. `artwork.ts` serves them.

import { getConfig, type Config } from "./config";
import { db } from "./db";

export const ARTWORK_HOST = "walter-r2.trakt.tv";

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

/** The stored poster URLs of an owner's Trakt rows, those the allowlist accepts. */
export async function traktArtwork(owner: string, ids: number[]): Promise<Map<number, string>> {
  const { rows } = await db().query<{ id: string; artwork: string | null }>(
    "SELECT id, data->>'artwork' AS artwork FROM media_items WHERE account_id = $1 AND source = 'trakt' AND id = ANY($2::bigint[])",
    [owner, ids],
  );
  return new Map(rows.flatMap((r) => (r.artwork && artworkAllowed(r.artwork) ? [[Number(r.id), r.artwork] as const] : [])));
}
