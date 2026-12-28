import { z } from "zod";
import { UNITS, unitSpec, type Unit } from "./registry";

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export const FORMS = ["novel", "novella", "short_story", "collection", "graphic_novel", "poetry", "other", "unknown"] as const;
export const CLASSIFICATIONS = ["fiction", "nonfiction", "unknown"] as const;
export type Form = (typeof FORMS)[number];
export type Classification = (typeof CLASSIFICATIONS)[number];

export const FORM_LABEL: Record<Form, string> = {
  novel: "Novel",
  novella: "Novella",
  short_story: "Short story",
  collection: "Collection",
  graphic_novel: "Graphic novel",
  poetry: "Poetry",
  other: "Other",
  unknown: "Unknown",
};
export const CLASSIFICATION_LABEL: Record<Classification, string> = {
  fiction: "Fiction",
  nonfiction: "Nonfiction",
  unknown: "Unknown",
};

export const STATUS_LABEL: Record<number, string> = {
  1: "Want to read",
  2: "Reading",
  3: "Read",
  4: "Paused",
  5: "Did not finish",
  6: "Ignored",
};

export type Provenance = "hardcover" | "tag" | "override" | "unknown";

export type SeriesRef = { id: number; name: string; position: number | null; featured: boolean };
export type CoverImage = { url: string; color: string | null; width: number | null; height: number | null };

/** Normalized Hardcover catalog + reading data for one book in one reader's library. */
export type Book = {
  id: number;
  userBookId: number;
  title: string;
  slug: string | null;
  authors: string[];
  pages: number | null;
  releaseYear: number | null;
  category: number | null;
  form: Form;
  formSource: Provenance;
  classification: Classification;
  classificationSource: Provenance;
  genres: string[];
  tags: string[];
  series: SeriesRef[];
  image: CoverImage | null;
  status: number;
  rating: number | null;
  dateAdded: string | null;
  firstRead: string | null;
  lastRead: string | null;
  readCount: number;
  /** Hardcover privacy setting of the library entry: 1 public, 2 followers, 3 private. */
  privacy: number;
  lists: number[];
  labels: string[];
  removed: boolean;
};

export const Overrides = z
  .object({
    form: z.enum(FORMS).optional(),
    classification: z.enum(CLASSIFICATIONS).optional(),
    labels: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  })
  .strict();
export type Overrides = z.infer<typeof Overrides>;

export type ListRef = { id: number; name: string; booksCount: number };

// ---------------------------------------------------------------------------
// Pile units
// ---------------------------------------------------------------------------

/** What one pile compares. Absent `config.unit` means book (every pile saved before SwipeSort). */
export { UNITS, type Unit };

/**
 * Observed watch facts a rule can ask for. Watchlist and Rated are independent of plays; In progress and
 * Caught up need a known count of aired regular episodes (shows and seasons only).
 */
export const WATCH_STATUSES = ["watched", "unwatched", "inProgress", "caughtUp", "watchlist", "rated"] as const;
export type WatchStatus = (typeof WATCH_STATUSES)[number];

// ---------------------------------------------------------------------------
// Shelf rules
// ---------------------------------------------------------------------------

const InClause = z.object({ field: z.enum(["form", "classification"]), op: z.literal("in"), values: z.array(z.string()).max(20) }).strict();
const SetClause = z
  .object({ field: z.enum(["genre", "tag", "label", "author"]), op: z.enum(["any", "all", "none"]), values: z.array(z.string().max(120)).max(50) })
  .strict();
const IdClause = z.object({ field: z.enum(["series", "list", "status", "showId"]), op: z.enum(["in", "notIn"]), values: z.array(z.number().int()).max(200) }).strict();
const WatchStatusClause = z.object({ field: z.literal("watchStatus"), op: z.enum(["any", "none"]), values: z.array(z.enum(WATCH_STATUSES)).max(WATCH_STATUSES.length) }).strict();
const SeriesShape = z.object({ field: z.literal("seriesShape"), op: z.enum(["standalone", "inSeries"]) }).strict();
const RangeClause = z
  .object({
    field: z.enum(["pages", "releaseYear", "readCount", "rating", "playCount", "seasonNumber"]),
    op: z.literal("range"),
    min: z.number().nullable().optional(),
    max: z.number().nullable().optional(),
  })
  .strict();
const DateClause = z
  .object({
    field: z.enum(["lastRead", "dateAdded", "firstWatched", "lastWatched"]),
    op: z.literal("range"),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })
  .strict();
const UnknownClause = z
  .object({ field: z.enum(["pages", "releaseYear", "rating", "lastRead", "dateAdded", "firstWatched", "lastWatched"]), op: z.literal("unknown") })
  .strict();

export const Clause = z.union([InClause, SetClause, IdClause, SeriesShape, RangeClause, DateClause, UnknownClause, WatchStatusClause]);
export type Clause = z.infer<typeof Clause>;

export type RuleGroup = { kind: "group"; mode: "all" | "any" | "not"; children: (RuleGroup | Clause)[] };
export const RuleGroup: z.ZodType<RuleGroup> = z.lazy(() =>
  z
    .object({
      kind: z.literal("group"),
      mode: z.enum(["all", "any", "not"]),
      children: z.array(z.union([RuleGroup, Clause])).max(100),
    })
    .strict(),
);

export const MAX_RULE_DEPTH = 5;
export const MAX_RULE_CLAUSES = 100;

// ---------------------------------------------------------------------------
// Shelf config
// ---------------------------------------------------------------------------

export const CustomGroup = z
  .object({ id: z.string().uuid(), name: z.string().trim().min(1).max(80), bookIds: z.array(z.number().int()).min(1).max(500) })
  .strict();
export type CustomGroup = z.infer<typeof CustomGroup>;

export const Grouping = z
  .object({
    series: z.enum(["individual", "group"]).default("individual"),
    seriesOverrides: z.record(z.string(), z.enum(["group", "individual"])).default({}),
    /** Book id -> series id to use when a book belongs to several series. */
    seriesChoice: z.record(z.string(), z.number().int()).default({}),
    custom: z.array(CustomGroup).max(200).default([]),
  })
  .strict();
export type Grouping = z.infer<typeof Grouping>;

export const Seed = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fresh") }).strict(),
  z.object({ kind: z.literal("ratings") }).strict(),
  z.object({ kind: z.literal("shelf"), shelfId: z.string().uuid(), name: z.string().max(120) }).strict(),
]);
export type Seed = z.infer<typeof Seed>;

export const ShelfConfig = z
  .object({
    rule: RuleGroup,
    membership: z.discriminatedUnion("mode", [
      z.object({ mode: z.literal("live") }).strict(),
      z.object({ mode: z.literal("frozen"), bookIds: z.array(z.number().int()).max(20000) }).strict(),
    ]),
    include: z.array(z.number().int()).max(5000).default([]),
    omit: z.array(z.number().int()).max(5000).default([]),
    grouping: Grouping,
    seed: Seed,
    topN: z.number().int().min(1).max(1000).nullable().default(null),
    /** Comparison unit, fixed at creation. Absent means book. Member ids are local media ids for non-books. */
    unit: z.enum(UNITS).optional(),
    /** File import a custom (`item`) pile was made from, fixed at creation. */
    importId: z.string().uuid().optional(),
  })
  .strict();
export type ShelfConfig = z.infer<typeof ShelfConfig>;

export const ShelfInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    question: z.string().trim().min(3).max(160),
    config: ShelfConfig,
  })
  .strict();
export type ShelfInput = z.infer<typeof ShelfInput>;

export const DEFAULT_QUESTION = unitSpec("book").copy.question;

export function emptyRule(): RuleGroup {
  return { kind: "group", mode: "all", children: [] };
}

export function defaultConfig(partial?: Partial<ShelfConfig>): ShelfConfig {
  return {
    rule: emptyRule(),
    membership: { mode: "live" },
    include: [],
    omit: [],
    grouping: { series: "individual", seriesOverrides: {}, seriesChoice: {}, custom: [] },
    seed: { kind: "fresh" },
    topN: null,
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// Entities (competitors)
// ---------------------------------------------------------------------------

/** `b:<bookId>`, `s:<seriesId>`, `g:<uuid>` or `m:<localMediaId>` (movies, TV and imported items). */
export type EntityKey = string;
export const EntityKey = z.string().regex(/^(b:\d+|s:\d+|g:[0-9a-f-]{36}|m:\d+)$/);

export type Entity = {
  key: EntityKey;
  /** `item` is one non-book library item (movie, show, season, episode or imported row); never a group. */
  kind: "book" | "series" | "custom" | "item";
  name: string;
  /** Secondary display lines: authors for books, subtitle lines for other items. */
  authors: string[];
  /** Member ids (book ids, or the local media id for `item`), ordered by series position where known. */
  bookIds: number[];
  /** Cover stack (first is front). */
  covers: (CoverImage | null)[];
};

// ---------------------------------------------------------------------------
// Evidence events
// ---------------------------------------------------------------------------

export const TIERS = ["S", "A", "B", "C", "D", "F"] as const;
export type Tier = (typeof TIERS)[number];
export const TierValue = z.enum(TIERS);

export const Action = z.discriminatedUnion("t", [
  /**
   * A decisive or tied preference between two competitors, as shown left (a) and right (b).
   * `scoped` (set by the server) marks one made while sorting within a tier: it is ordinary evidence
   * but leaves an order you arranged by hand alone.
   */
  z.object({ t: z.literal("judge"), a: EntityKey, b: EntityKey, r: z.enum(["a", "b", "tie"]), scoped: z.literal(true).optional() }).strict(),
  /** Skip a pair: no evidence; suppresses this pair for the round. */
  z.object({ t: z.literal("skip"), a: EntityKey, b: EntityKey }).strict(),
  /** Skip one side (e.g. "haven't read / don't remember"): suppresses that competitor for the round. */
  z.object({ t: z.literal("skipSide"), key: EntityKey, other: EntityKey }).strict(),
  z.object({ t: z.literal("exclude"), keys: z.array(EntityKey).min(1).max(1000) }).strict(),
  z.object({ t: z.literal("restore"), keys: z.array(EntityKey).min(1).max(1000) }).strict(),
  /** Declare tier (null = unplace) and optionally reorder within the row before `before`. */
  z
    .object({ t: z.literal("tier"), keys: z.array(EntityKey).min(1).max(1000), tier: TierValue.nullable(), before: EntityKey.nullable().default(null) })
    .strict(),
  /**
   * Direct placement: move `keys` (as a block) so the first lands at 1-based `position` in the
   * active ranking. `targets` and `order` are filled in by the server at append time.
   */
  z
    .object({
      t: z.literal("place"),
      keys: z.array(EntityKey).min(1).max(1000),
      position: z.number().int().min(1),
      targets: z.record(z.string(), z.number()).optional(),
      order: z.array(EntityKey).optional(),
    })
    .strict(),
  /** Undo the most recent effective undoable event (resolved by the server to `ref`). */
  z.object({ t: z.literal("undo"), ref: z.number().int().optional() }).strict(),
]);
export type Action = z.infer<typeof Action>;

export type StoredEvent = { seq: number; actionId: string; action: Action; at: string };

// ---------------------------------------------------------------------------
// Rounds (session state)
// ---------------------------------------------------------------------------

export const GOALS = ["continue", "top", "focus", "quick"] as const;
export type Goal = (typeof GOALS)[number];

export type Prompt = { a: EntityKey; b: EntityKey };

export type RoundSnapshot = {
  prompt: Prompt | null;
  count: number;
  choices: number;
  skips: number;
  seen: string[];
  skippedSides: EntityKey[];
  recent: EntityKey[];
  /** Side of the previous prompt's decisive winner (Continue only); absent in legacy snapshots. */
  winnerSide?: "a" | "b" | null;
  quickIndex: number;
};

export type Round = {
  goal: Goal;
  focus: EntityKey | null;
  topN: number;
  prompt: Prompt | null;
  count: number;
  choices: number;
  skips: number;
  /** Unordered pair keys `a|b` (sorted) already asked this round. */
  seen: string[];
  skippedSides: EntityKey[];
  /** Competitors from the last two prompts. */
  recent: EntityKey[];
  /** Side (in the previous prompt, which `recent` lists as [a, b]) of its decisive winner; Continue only. */
  winnerSide?: "a" | "b" | null;
  /** Ranking (keys) at round start. */
  startOrder: EntityKey[];
  /** Legacy: rounds used to end after ten prompts with this summary. Always null in new rounds. */
  recap: { choices: number; skips: number; moved: number } | null;
  /** Continue within one tier: only pairs of items you put in this tier. Absent in older rounds. */
  compareTier?: Tier | null;
  /** The pile's next event seq when the round began: Undo within a tier stops here. Absent in older rounds. */
  startSeq?: number;
  /** Quick tier queue and cursor. */
  quick: EntityKey[];
  quickIndex: number;
  /** Stack of (event seq, pre-action snapshot) so undo restores the prompt. */
  stack: { seq: number; snap: RoundSnapshot }[];
};

export const RoundRequest = z
  .object({
    goal: z.enum(GOALS),
    focus: EntityKey.nullable().optional(),
    topN: z.number().int().min(1).max(1000).optional(),
    fresh: z.boolean().optional(),
    /** Quick tier: advance the cursor (skip) without declaring a tier. */
    quickIndex: z.number().int().min(0).optional(),
    /** Continue only: compare just the items in this tier (the rest of the pile still learns from it). */
    compareTier: TierValue.optional(),
  })
  .strict()
  .refine((r) => !r.compareTier || r.goal === "continue", { message: "compareTier needs the continue goal", path: ["compareTier"] });
export type RoundRequest = z.infer<typeof RoundRequest>;

export const ActionRequest = z
  .object({
    actionId: z.string().uuid(),
    revision: z.number().int().min(0),
    action: Action,
    nextPrompt: z.object({ a: EntityKey, b: EntityKey }).strict().nullable().optional(),
    /** The tier session this was done in: refused when the pile's round is no longer that session. */
    within: TierValue.optional(),
    /** A comparison set aside by a conflict that you chose to keep: it need not be the current pair. */
    reviewed: z.literal(true).optional(),
  })
  .strict();
export type ActionRequest = z.infer<typeof ActionRequest>;

// ---------------------------------------------------------------------------
// Projection (fitted view of a shelf)
// ---------------------------------------------------------------------------

export type EntityEstimate = {
  key: EntityKey;
  mean: number;
  sd: number;
  rank: number;
  /** 5th and 95th percentile rank across posterior draws. */
  lo: number;
  hi: number;
  pTop: number;
  placed: boolean;
  suggested: Tier | null;
  /** True when the 90% interval straddles a tier boundary. */
  boundary: boolean;
};

export type Projection = {
  revision: number;
  engine: string;
  topN: number;
  /** Placed active competitors in display order. */
  order: EntityKey[];
  /** Active competitors with no evidence yet. */
  unplaced: EntityKey[];
  estimates: Record<EntityKey, EntityEstimate>;
  /** True when the order shown is the reader's latest direct placement. */
  manualOrder: boolean;
};

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

export const ShareOptions = z
  .object({
    title: z.string().trim().min(1).max(80),
    showQuestion: z.boolean(),
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("ranking") }).strict(),
      z.object({ kind: z.literal("top"), n: z.number().int().min(1).max(500) }).strict(),
      z.object({ kind: z.literal("tiers") }).strict(),
    ]),
    includeNonPublic: z.boolean().default(false),
  })
  .strict();
export type ShareOptions = z.infer<typeof ShareOptions>;

export type PublicEntry = {
  rank: number | null;
  tier: Tier | null;
  title: string;
  authors: string[];
  covers: { url: string; imageId: string }[];
  members: number;
};

/**
 * One entry of a published movie, TV or imported pile. Keys depend on the unit and nothing else is
 * ever added: movie and show have `year`; season adds `show` and `season`; episode adds `show`,
 * `season` and `episode`; album and track have their artist as `show`; an imported item has `subtitle` lines. `poster` is an opaque public image
 * id (never a URL) and exists only for Trakt units.
 */
export type PublicMediaEntry = {
  rank: number | null;
  tier: Tier | null;
  title: string;
  year?: number | null;
  show?: string;
  season?: number | null;
  episode?: number | null;
  subtitle?: string[];
  poster?: { imageId: string } | null;
};

export type PublicShelfOf<E> = {
  title: string;
  question: string | null;
  scope: ShareOptions["scope"];
  entries: E[];
  publishedAt: string;
};

/** A published book pile: the original payload shape. */
export type PublicShelf = PublicShelfOf<PublicEntry> & { unit?: undefined };

/** A published movie, TV or imported pile. `unit` is present here and never on a book pile. */
export type PublicMediaShelf = PublicShelfOf<PublicMediaEntry> & { unit: Exclude<Unit, "book"> };

/** Any published pile. */
export type AnyPublicShelf = PublicShelf | PublicMediaShelf;
