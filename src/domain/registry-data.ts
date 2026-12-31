// What SwipeSort can rank and where it comes from, as plain data. Everything else (types, copy, rule
// fields, templates, tabs, sign-in methods) derives from these two objects through `registry.ts`; key
// order is display order. Nothing here runs, so a test can replace this one module.

import type { Clause, WatchStatus } from "./types";

export type UnitSpec = {
  /** `library`: Hardcover books. `media`: rows of `media_items`. */
  storage: "library" | "media";
  /** The unit an item belongs to. The item's stored `show.id` is the parent's external key in the same source. */
  parent?: string;
  copy: {
    /** "book", "movie", "show", "season", "episode", "item". */
    singular: string;
    plural: string;
    /** Past participle for having finished one: read, watched, played, seen. */
    finished: string;
    /** Default comparison question for a new pile of this unit. */
    question: string;
    /** Visible pile type; the three TV units share "TV". */
    type: string;
    /** Capitalized plural for pickers and headings ("Books", "Movies", "Shows", "Seasons", "Episodes", "Items"). */
    label: string;
    /** The noun a suggested pile name is built from ("TV Shows"). */
    pile: string;
  };
  /** The Library tab and New pile type it belongs to; units that share one get a second picker. */
  collection: { id: string; label: string };
  ruleFields: readonly Clause["field"][];
  /** Statuses a rule may ask for. Progress needs an episode denominator (shows and seasons only). */
  watchStatuses: readonly WatchStatus[];
};

export type SourceSpec = {
  label: string;
  /** What it brings, shown as its connection row's heading. */
  describe: string;
  units: readonly string[];
  /** `oauth` sources are also sign-in methods; `username` ones only connect; `file` ones have no connection. */
  auth: "oauth" | "username" | "file";
  /** For whoever runs the server: what to set when it isn't configured. */
  setupHint?: string;
  attribution?: string;
  /**
   * Pages of the service that must be linked wherever its data shows, with the attribution linking to
   * `home`. `{user}`, `{artist}` and `{title}` are filled in; the rest are keyed by unit.
   */
  links?: { home: string; user: string } & Record<string, string>;
  /** What a sync counts, when that isn't the units themselves. */
  counts?: string;
  /** Left out of everything unless `gates.ts` opens it. */
  gated?: true;
};

const TV = { id: "tv", label: "TV" } as const;
const SCREEN_FIELDS = ["genre", "releaseYear", "rating", "playCount", "firstWatched", "lastWatched", "watchStatus"] as const;
const PLAIN_STATUSES = ["watched", "unwatched", "watchlist", "rated"] as const;
const MUSIC = { id: "music", label: "Music" } as const;
const PLAY_FIELDS = ["playCount", "firstWatched", "lastWatched"] as const;
const PROGRESS_STATUSES = ["watched", "unwatched", "inProgress", "caughtUp", "watchlist", "rated"] as const;

export const units = {
  book: {
    storage: "library",
    copy: { singular: "book", plural: "books", finished: "read", question: "Which book did you like more?", type: "Books", label: "Books", pile: "Books" },
    collection: { id: "books", label: "Books" },
    ruleFields: ["form", "classification", "genre", "tag", "label", "author", "series", "list", "status", "seriesShape", "pages", "releaseYear", "readCount", "rating", "lastRead", "dateAdded"],
    watchStatuses: [],
  },
  movie: {
    storage: "media",
    copy: { singular: "movie", plural: "movies", finished: "watched", question: "Which movie did you like more?", type: "Movies", label: "Movies", pile: "Movies" },
    collection: { id: "movies", label: "Movies" },
    ruleFields: SCREEN_FIELDS,
    watchStatuses: PLAIN_STATUSES,
  },
  show: {
    storage: "media",
    copy: { singular: "show", plural: "shows", finished: "watched", question: "Which show did you like more?", type: "TV", label: "Shows", pile: "TV Shows" },
    collection: TV,
    ruleFields: [...SCREEN_FIELDS, "showId"],
    watchStatuses: PROGRESS_STATUSES,
  },
  season: {
    storage: "media",
    parent: "show",
    copy: { singular: "season", plural: "seasons", finished: "watched", question: "Which season did you like more?", type: "TV", label: "Seasons", pile: "TV Seasons" },
    collection: TV,
    ruleFields: [...SCREEN_FIELDS, "showId", "seasonNumber"],
    watchStatuses: PROGRESS_STATUSES,
  },
  episode: {
    storage: "media",
    parent: "show",
    copy: { singular: "episode", plural: "episodes", finished: "watched", question: "Which episode did you like more?", type: "TV", label: "Episodes", pile: "TV Episodes" },
    collection: TV,
    ruleFields: [...SCREEN_FIELDS, "showId", "seasonNumber"],
    watchStatuses: PLAIN_STATUSES,
  },
  // An album's or track's `show` is its artist. How often something was played decides what a pile
  // holds, never where it ranks.
  artist: {
    storage: "media",
    copy: { singular: "artist", plural: "artists", finished: "played", question: "Which artist do you like more?", type: "Music", label: "Artists", pile: "Artists" },
    collection: MUSIC,
    ruleFields: PLAY_FIELDS,
    watchStatuses: [],
  },
  album: {
    storage: "media",
    parent: "artist",
    copy: { singular: "album", plural: "albums", finished: "played", question: "Which album do you like more?", type: "Music", label: "Albums", pile: "Albums" },
    collection: MUSIC,
    ruleFields: [...PLAY_FIELDS, "showId", "releaseYear"],
    watchStatuses: [],
  },
  track: {
    storage: "media",
    parent: "artist",
    copy: { singular: "track", plural: "tracks", finished: "played", question: "Which track do you like more?", type: "Music", label: "Tracks", pile: "Tracks" },
    collection: MUSIC,
    ruleFields: [...PLAY_FIELDS, "showId", "releaseYear"],
    watchStatuses: [],
  },
  // Imported rows carry no filterable facts.
  item: {
    storage: "media",
    copy: { singular: "item", plural: "items", finished: "seen", question: "Which do you prefer?", type: "Imported list", label: "Items", pile: "Items" },
    collection: { id: "imports", label: "Imports" },
    ruleFields: [],
    watchStatuses: [],
  },
} as const satisfies Record<string, UnitSpec>;

export const sources = {
  hardcover: {
    label: "Hardcover",
    describe: "Hardcover · Books",
    units: ["book"],
    auth: "oauth",
    setupHint: "set HARDCOVER_CLIENT_ID and HARDCOVER_CLIENT_SECRET from your Hardcover developer app",
  },
  trakt: {
    label: "Trakt",
    describe: "Trakt · Movies and TV",
    units: ["movie", "show", "season", "episode"],
    auth: "oauth",
    setupHint: "set TRAKT_CLIENT_ID to the Client ID of your Trakt app",
    attribution: "SwipeSort uses Trakt but is not endorsed or certified by Trakt.",
  },
  lastfm: {
    label: "Last.fm",
    describe: "Last.fm · Music",
    units: ["artist", "album", "track"],
    auth: "username",
    setupHint: "set LASTFM_API_KEY to your Last.fm API key",
    attribution: "Powered by AudioScrobbler and Last.fm",
    links: {
      home: "https://www.last.fm",
      user: "https://www.last.fm/user/{user}",
      artist: "https://www.last.fm/music/{artist}",
      album: "https://www.last.fm/music/{artist}/{title}",
      track: "https://www.last.fm/music/{artist}/_/{title}",
    },
    counts: "plays",
    gated: true,
  },
  import: { label: "Imported file", describe: "Imported file · Anything", units: ["item"], auth: "file" },
} as const satisfies Record<string, SourceSpec>;
