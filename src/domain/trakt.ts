// Pure normalization of staged Trakt pages into movie, show, season and episode rows.
// No I/O: the server stages raw pages and hands them here when a run completes.
//
// Rules: history is deduplicated by history id; ratings are personal ratings only (Trakt 1–10);
// shows and seasons are derived only from records associated with them (watched, rated or
// watchlisted); a show or season rating never creates watched children; specials (season 0) stay
// separately identifiable and never count toward regular completion; unknown counts stay null.

import type { sources } from "./registry-data";
import { MediaData, type MediaDataInput } from "./media";

export type TraktIds = { trakt?: unknown; slug?: unknown; imdb?: unknown; tmdb?: unknown; tvdb?: unknown };
export type TraktImages = Record<string, unknown>;
export type TraktMovie = { title?: unknown; year?: unknown; ids?: TraktIds; genres?: unknown; images?: TraktImages };
export type TraktShow = { title?: unknown; year?: unknown; ids?: TraktIds; genres?: unknown; network?: unknown; images?: TraktImages };
export type TraktSeason = { number?: unknown; title?: unknown; ids?: TraktIds; aired_episodes?: unknown; episode_count?: unknown; first_aired?: unknown; images?: TraktImages };
export type TraktEpisode = { season?: unknown; number?: unknown; title?: unknown; ids?: TraktIds; first_aired?: unknown; images?: TraktImages };

export type HistoryRow = { id?: unknown; watched_at?: unknown; type?: unknown; movie?: TraktMovie; show?: TraktShow; episode?: TraktEpisode };
export type RatingRow = { rated_at?: unknown; rating?: unknown; type?: unknown; movie?: TraktMovie; show?: TraktShow; season?: TraktSeason; episode?: TraktEpisode };
export type WatchlistRow = { listed_at?: unknown; type?: unknown; movie?: TraktMovie; show?: TraktShow; season?: TraktSeason; episode?: TraktEpisode };
/** One staged `/shows/{id}/seasons?extended=full` response. */
export type ShowSeasons = { showId: number; seasons: TraktSeason[] };

export type TraktPages = {
  historyMovies: HistoryRow[];
  historyEpisodes: HistoryRow[];
  ratings: RatingRow[];
  watchlist: WatchlistRow[];
  showSeasons: ShowSeasons[];
};

export type TraktUpsert = { externalKey: string; data: MediaDataInput };
export type TraktUnit = (typeof sources.trakt.units)[number];
export type TraktSnapshot = Record<TraktUnit, TraktUpsert[]> & { skipped: number };

// ---------------------------------------------------------------------------
// Field helpers
// ---------------------------------------------------------------------------

/** A positive integer Trakt id, or null. */
export function traktId(ids: TraktIds | undefined): number | null {
  const v = ids?.trakt;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const int = (v: unknown, min = 0): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min ? v : null);
const text = (v: unknown, max = 500): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** A timestamp normalized to ISO 8601 (so string order is time order), or null. */
export function isoDate(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const year = (v: unknown): number | null => {
  const y = int(v);
  return y != null && y >= 1800 && y <= 3000 ? y : null;
};
const yearOf = (iso: unknown): number | null => {
  const d = isoDate(iso);
  return d ? year(Number(d.slice(0, 4))) : null;
};

/** Trakt genre slugs ("science-fiction") as display names ("Science Fiction"). */
export function genreName(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ")
    .slice(0, 120);
}
const genres = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((g): g is string => typeof g === "string" && !!g.trim()).map(genreName))].slice(0, 50) : [];

/** Personal rating on Trakt's 1–10 scale, or null (0 and missing mean "not rated"). */
const rating = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 10 ? v : null);

/** Trakt image paths are often scheme-less ("walter-r2.trakt.tv/images/…"): make them absolute HTTPS. */
export function absoluteImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 2048) return null;
  const withScheme = s.startsWith("//") ? `https:${s}` : /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
  try {
    return new URL(withScheme).toString();
  } catch {
    return null;
  }
}

/** The first poster of an images object. */
function poster(images: TraktImages | undefined, allowed: (url: string) => boolean): string | null {
  const list = images?.poster;
  const candidates = Array.isArray(list) ? list : typeof list === "string" ? [list] : [];
  for (const c of candidates) {
    const url = absoluteImageUrl(c);
    if (url && allowed(url)) return url;
  }
  return null;
}

const earlier = (a: string | null, b: string | null) => (a && b ? (a < b ? a : b) : a ?? b);
const later = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : a ?? b);

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

type Facts = { plays: number; firstWatched: string | null; lastWatched: string | null; rating: number | null; ratedAt: string | null; watchlisted: boolean; watchlistedAt: string | null };
const noFacts = (): Facts => ({ plays: 0, firstWatched: null, lastWatched: null, rating: null, ratedAt: null, watchlisted: false, watchlistedAt: null });

type ShowAcc = { id: number; show: TraktShow; facts: Facts; watchedRegular: Set<number> };
type SeasonAcc = { showId: number; number: number; season: TraktSeason | null; facts: Facts; watched: Set<number> };
type EpisodeAcc = { id: number; showId: number; episode: TraktEpisode; season: number; number: number | null; facts: Facts };
type MovieAcc = { id: number; movie: TraktMovie; facts: Facts };

function play(f: Facts, at: string | null) {
  f.plays += 1;
  f.firstWatched = earlier(f.firstWatched, at);
  f.lastWatched = later(f.lastWatched, at);
}
function rate(f: Facts, r: number | null, at: string | null) {
  if (r == null) return;
  // Duplicate rating records: the most recent wins.
  if (f.rating == null || (at && (!f.ratedAt || at >= f.ratedAt))) {
    f.rating = r;
    f.ratedAt = at;
  }
}
function list(f: Facts, at: string | null) {
  f.watchlisted = true;
  f.watchlistedAt = earlier(f.watchlistedAt, at);
}

const seasonKey = (showId: number, n: number) => `${showId}:${n}`;

export type NormalizeOptions = {
  /** Whether a remote artwork URL may be stored (the image allowlist). Defaults to none. */
  imageAllowed?: (url: string) => boolean;
};

/** Turn a complete run's staged pages into one snapshot per unit. Invalid records are skipped and counted. */
export function normalizeTrakt(pages: TraktPages, opts: NormalizeOptions = {}): TraktSnapshot {
  const allowed = opts.imageAllowed ?? (() => false);
  let skipped = 0;
  const movies = new Map<number, MovieAcc>();
  const shows = new Map<number, ShowAcc>();
  const seasons = new Map<string, SeasonAcc>();
  const episodes = new Map<number, EpisodeAcc>();

  const movieAcc = (m: TraktMovie | undefined): MovieAcc | null => {
    const id = traktId(m?.ids);
    if (!m || id == null) return null;
    let acc = movies.get(id);
    if (!acc) movies.set(id, (acc = { id, movie: m, facts: noFacts() }));
    return acc;
  };
  const showAcc = (s: TraktShow | undefined): ShowAcc | null => {
    const id = traktId(s?.ids);
    if (!s || id == null) return null;
    let acc = shows.get(id);
    if (!acc) shows.set(id, (acc = { id, show: s, facts: noFacts(), watchedRegular: new Set() }));
    // Keep the richest copy of the show object (extended fields may be missing on some records).
    else if (!acc.show.images && s.images) acc.show = { ...acc.show, ...s };
    return acc;
  };
  const seasonAcc = (show: ShowAcc, n: number, season: TraktSeason | null): SeasonAcc => {
    const key = seasonKey(show.id, n);
    let acc = seasons.get(key);
    if (!acc) seasons.set(key, (acc = { showId: show.id, number: n, season, facts: noFacts(), watched: new Set() }));
    else if (season && !acc.season) acc.season = season;
    return acc;
  };
  const episodeAcc = (show: ShowAcc, e: TraktEpisode | undefined): EpisodeAcc | null => {
    const id = traktId(e?.ids);
    const season = int(e?.season);
    if (!e || id == null || season == null) return null;
    let acc = episodes.get(id);
    if (!acc) episodes.set(id, (acc = { id, showId: show.id, episode: e, season, number: int(e.number), facts: noFacts() }));
    return acc;
  };

  // History: one record per play, deduplicated by history id across pages.
  const seenHistory = new Set<string>();
  const fresh = (r: HistoryRow): boolean => {
    const hid = typeof r.id === "number" || typeof r.id === "string" ? String(r.id) : null;
    if (hid == null) return true; // no id: cannot be deduplicated, count it
    if (seenHistory.has(hid)) return false;
    seenHistory.add(hid);
    return true;
  };
  for (const r of pages.historyMovies) {
    if (!r || typeof r !== "object" || !fresh(r)) continue;
    const m = movieAcc(r.movie);
    if (!m) {
      skipped++;
      continue;
    }
    play(m.facts, isoDate(r.watched_at));
  }
  for (const r of pages.historyEpisodes) {
    if (!r || typeof r !== "object" || !fresh(r)) continue;
    const s = showAcc(r.show);
    const e = s ? episodeAcc(s, r.episode) : null;
    if (!s || !e) {
      skipped++;
      continue;
    }
    const at = isoDate(r.watched_at);
    play(e.facts, at);
    const season = seasonAcc(s, e.season, null);
    play(season.facts, at);
    play(s.facts, at);
    season.watched.add(e.id);
    if (e.season > 0) s.watchedRegular.add(e.id);
  }

  for (const r of pages.ratings) {
    if (!r || typeof r !== "object") continue;
    const value = rating(r.rating);
    const at = isoDate(r.rated_at);
    if (r.type === "movie") {
      const m = movieAcc(r.movie);
      if (m) rate(m.facts, value, at);
      else skipped++;
    } else if (r.type === "show") {
      const s = showAcc(r.show);
      if (s) rate(s.facts, value, at);
      else skipped++;
    } else if (r.type === "season") {
      const s = showAcc(r.show);
      const n = int(r.season?.number);
      if (s && n != null) rate(seasonAcc(s, n, r.season ?? null).facts, value, at);
      else skipped++;
    } else if (r.type === "episode") {
      const s = showAcc(r.show);
      const e = s ? episodeAcc(s, r.episode) : null;
      if (s && e) {
        rate(e.facts, value, at);
        seasonAcc(s, e.season, null);
      } else skipped++;
    }
  }

  for (const r of pages.watchlist) {
    if (!r || typeof r !== "object") continue;
    const at = isoDate(r.listed_at);
    if (r.type === "movie") {
      const m = movieAcc(r.movie);
      if (m) list(m.facts, at);
      else skipped++;
    } else if (r.type === "show") {
      const s = showAcc(r.show);
      if (s) list(s.facts, at);
      else skipped++;
    } else if (r.type === "season") {
      const s = showAcc(r.show);
      const n = int(r.season?.number);
      if (s && n != null) list(seasonAcc(s, n, r.season ?? null).facts, at);
      else skipped++;
    } else if (r.type === "episode") {
      const s = showAcc(r.show);
      const e = s ? episodeAcc(s, r.episode) : null;
      if (s && e) {
        list(e.facts, at);
        seasonAcc(s, e.season, null);
      } else skipped++;
    }
  }

  // Aired regular episode counts per show and season, from the seasons metadata fetched for touched shows.
  const aired = new Map<number, Map<number, { aired: number | null; season: TraktSeason }>>();
  for (const page of pages.showSeasons) {
    if (!page || !Number.isSafeInteger(page.showId) || !Array.isArray(page.seasons)) continue;
    const bySeason = new Map<number, { aired: number | null; season: TraktSeason }>();
    for (const s of page.seasons) {
      const n = int(s?.number);
      if (n == null) continue;
      bySeason.set(n, { aired: int(s.aired_episodes), season: s });
    }
    aired.set(page.showId, bySeason);
  }

  const out: TraktSnapshot = { movie: [], show: [], season: [], episode: [], skipped: 0 };
  const push = (unit: TraktUnit, externalKey: string, data: MediaDataInput) => {
    const ok = MediaData.safeParse(data);
    if (ok.success) out[unit].push({ externalKey, data: ok.data });
    else skipped++;
  };
  const factsData = (f: Facts) => ({
    plays: f.plays,
    firstWatched: f.firstWatched,
    lastWatched: f.lastWatched,
    rating: f.rating,
    ratingMax: 10,
    ratedAt: f.ratedAt,
    watchlisted: f.watchlisted,
    watchlistedAt: f.watchlistedAt,
  });

  for (const m of movies.values()) {
    const y = year(m.movie.year);
    push("movie", String(m.id), {
      title: text(m.movie.title) ?? "Untitled",
      subtitle: y != null ? [String(y)] : [],
      artwork: poster(m.movie.images, allowed),
      releaseYear: y,
      genres: genres(m.movie.genres),
      ...factsData(m.facts),
    });
  }

  const showName = new Map<number, string>();
  const showArt = new Map<number, string | null>();
  for (const s of shows.values()) {
    const name = text(s.show.title) ?? "Untitled";
    const art = poster(s.show.images, allowed);
    showName.set(s.id, name);
    showArt.set(s.id, art);
    const y = year(s.show.year);
    const meta = aired.get(s.id);
    // Known only when the show's seasons were fetched: the sum over regular seasons.
    let airedRegular: number | null = null;
    if (meta) {
      airedRegular = 0;
      for (const [n, v] of meta) {
        if (n === 0) continue;
        if (v.aired == null) {
          airedRegular = null;
          break;
        }
        airedRegular += v.aired;
      }
    }
    push("show", String(s.id), {
      title: name,
      subtitle: [y != null ? String(y) : null, text(s.show.network, 200)].filter((x): x is string => !!x),
      artwork: art,
      releaseYear: y,
      genres: genres(s.show.genres),
      ...factsData(s.facts),
      airedRegular,
      watchedRegular: s.watchedRegular.size,
      show: { id: s.id, name },
    });
  }

  for (const se of seasons.values()) {
    const meta = aired.get(se.showId)?.get(se.number);
    const special = se.number === 0;
    const raw = meta?.season ?? se.season;
    push("season", seasonKey(se.showId, se.number), {
      title: text(raw?.title) ?? (special ? "Specials" : `Season ${se.number}`),
      subtitle: [],
      artwork: poster(raw?.images, allowed) ?? showArt.get(se.showId) ?? null,
      releaseYear: yearOf(raw?.first_aired),
      genres: genres(shows.get(se.showId)?.show.genres),
      ...factsData(se.facts),
      // Specials never count toward regular completion.
      airedRegular: special ? null : meta ? meta.aired : null,
      watchedRegular: special ? null : se.watched.size,
      show: { id: se.showId, name: showName.get(se.showId) ?? "Untitled" },
      seasonNumber: se.number,
    });
  }

  for (const e of episodes.values()) {
    push("episode", String(e.id), {
      title: text(e.episode.title) ?? (e.number != null ? `Episode ${e.number}` : "Episode"),
      subtitle: [],
      artwork: showArt.get(e.showId) ?? null,
      releaseYear: yearOf(e.episode.first_aired),
      genres: genres(shows.get(e.showId)?.show.genres),
      ...factsData(e.facts),
      show: { id: e.showId, name: showName.get(e.showId) ?? "Untitled" },
      seasonNumber: e.season,
      episodeNumber: e.number,
    });
  }

  out.skipped = skipped;
  return out;
}

/** Show ids with at least one recorded episode play: the only shows whose season counts are fetched. */
export function watchedShowIds(historyEpisodes: HistoryRow[]): number[] {
  const ids = new Set<number>();
  for (const r of historyEpisodes) {
    const id = r && typeof r === "object" ? traktId(r.show?.ids) : null;
    if (id != null && traktId(r.episode?.ids) != null) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
}
