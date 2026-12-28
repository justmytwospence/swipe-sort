import { z } from "zod";
import { patch } from "@/client/api";
import { booksSnapshot, currentMe, loadMe, mediaSnapshot, reloadLibrary, reloadMedia } from "@/client/library";
import { collectionOptions, groupLabelUpdates, mediaSorts, queryBooks, queryMedia, SORTS, type MediaSort, type SortKey } from "@/client/libraryQuery";
import { freshShelves, shelvesState } from "@/client/shelves";
import { hasWatchStatus, MEDIA_UNITS, mediaTitle, watchStatusesFor, type MediaItem } from "@/domain/media";
import { CLASSIFICATIONS, CLASSIFICATION_LABEL, FORMS, FORM_LABEL, STATUS_LABEL, type Book, type WatchStatus } from "@/domain/types";
import { collectionUnits, sourceSpec, unitSpec } from "@/domain/registry";
import { copyForUnit, WATCH_STATUS_LABEL } from "@/ui/copy";
import { appUnits, BridgeError, toEntity } from "./bridge";

const unit = z.enum(["book", ...MEDIA_UNITS]);
const scope = z.object({ unit, importId: z.uuid().optional() });
const pageSchema = scope.extend({
  query: z.string().max(500).default(""), sort: z.string().optional(), direction: z.enum(["asc", "desc"]).optional(),
  filters: z.object({ statuses: z.array(z.string()).default([]), forms: z.array(z.enum(FORMS)).default([]),
    classes: z.array(z.enum(CLASSIFICATIONS)).default([]), genres: z.array(z.string().max(200)).max(200).default([]),
    unknownForm: z.boolean().default(false), showRemoved: z.boolean().default(false) }).strict().optional(),
  offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(60).default(60),
}).strict();
const detailSchema = scope.extend({ id: z.number().int().positive() }).strict();
const updateSchema = z.object({ ids: z.array(z.number().int().positive()).min(1).max(2000), change: z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("form"), value: z.enum(FORMS).nullable() }).strict(),
  z.object({ kind: z.literal("classification"), value: z.enum(CLASSIFICATIONS).nullable() }).strict(),
  z.object({ kind: z.literal("label"), value: z.string().trim().min(1).max(40) }).strict(),
  z.object({ kind: z.literal("labels"), value: z.array(z.string().trim().min(1).max(40)).max(30).nullable() }).strict(),
]) }).strict();

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new BridgeError("bad_request", "Invalid library request.");
  return result.data;
}

async function account() {
  const me = currentMe() ?? await loadMe();
  if (!me) throw new BridgeError("unauthorized", "Sign in to open your library.");
  const check = () => {
    if (currentMe()?.account.id !== me.account.id) throw new BridgeError("unauthorized", "The signed-in account changed.");
  };
  return { me, check };
}

async function itemsFor(s: z.infer<typeof scope>, check: () => void) {
  if ((s.unit === "item") !== !!s.importId) throw new BridgeError("bad_request", "Choose an import for imported items only.");
  if (s.unit === "book") {
    if (!booksSnapshot().loaded) await reloadLibrary();
    check();
    const b = booksSnapshot();
    if (!b.loaded) throw new BridgeError(b.error === "Offline" ? "offline" : "load_failed", b.error ?? "Library unavailable.");
    return { books: b.books, media: [], revision: b.revision };
  }
  const u = s.unit;
  if (!mediaSnapshot(u, s.importId).loaded) await reloadMedia(u, s.importId);
  check();
  const m = mediaSnapshot(u, s.importId);
  if (!m.loaded) throw new BridgeError(m.error === "Offline" ? "offline" : "load_failed", m.error ?? "Library unavailable.");
  return { books: [], media: m.items, revision: m.revision };
}

const bookRow = (b: Book) => ({ id: b.id, removed: b.removed, subtitle: b.authors[0] ?? "Unknown author", entity: toEntity({ key: `b:${b.id}`, kind: "book", name: b.title, authors: b.authors, covers: [b.image] }) });
const mediaRow = (m: MediaItem) => ({ id: m.id, removed: m.removed, subtitle: m.subtitle[0] ?? (m.releaseYear != null ? String(m.releaseYear) : ""), entity: toEntity({ key: `m:${m.id}`, kind: "item", name: mediaTitle(m), authors: m.subtitle, covers: [m.image] }) });
type Option = { key: string; label: string; count: number };
type Group = { key: string; label: string; options: Option[] };
const counts = <T>(rows: readonly T[], options: [string, string][], pred: (row: T, key: string) => boolean): Option[] => options.map(([key, label]) => ({ key, label, count: rows.filter((r) => pred(r, key)).length }));
function genreOptions(items: readonly { genres: string[] }[]) {
  const totals = new Map<string, number>();
  for (const item of items) for (const genre of item.genres) totals.set(genre, (totals.get(genre) ?? 0) + 1);
  return [...totals].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([key, count]) => ({ key, label: key, count }));
}

export async function libraryPage(args: unknown) {
  const q = parse(pageSchema, args);
  const { me, check } = await account();
  if (!shelvesState().shelves) await freshShelves();
  check();
  const imports = [...new Map((shelvesState().shelves ?? []).filter((s) => s.unit === "item" && s.importId).map((s) => [s.importId!, { id: s.importId!, name: s.name }])).values()];
  if (q.importId && !imports.some((i) => i.id === q.importId)) throw new BridgeError("bad_request", "That import isn't in your library.");
  const f = q.filters ?? { statuses: [], forms: [], classes: [], genres: [], unknownForm: false, showRemoved: false };
  const { books, media, revision } = await itemsFor(q, check);
  const isBook = q.unit === "book";
  const sorts = q.unit === "book" ? SORTS : mediaSorts(q.unit);
  const sort = q.sort ? sorts.find((s) => s.key === q.sort) : sorts[0];
  if (!sort) throw new BridgeError("bad_request", "That sort isn't available in this collection.");
  const watch = q.unit === "book" ? [] : watchStatusesFor(q.unit);
  if (f.statuses.some((s) => !(isBook ? Object.hasOwn(STATUS_LABEL, s) : watch.includes(s as WatchStatus))) || (!isBook && (f.forms.length || f.classes.length || f.unknownForm)) || (q.unit === "item" && (f.genres.length || f.showRemoved))) {
    throw new BridgeError("bad_request", "Those filters aren't available in this collection.");
  }
  const sortArgs = { dq: q.query, genres: f.genres, showRemoved: f.showRemoved, dir: q.direction ?? sort.dir };
  const result = isBook ? queryBooks(books, { ...sortArgs, sort: sort.key as SortKey, status: f.statuses.map(Number), forms: f.forms, classes: f.classes, unknownForm: f.unknownForm })
    : queryMedia(media, { ...sortArgs, sort: sort.key as MediaSort, statuses: f.statuses as WatchStatus[] });
  const groups: Group[] = [];
  const bookLive = books.filter((b) => !b.removed), mediaLive = media.filter((m) => !m.removed);
  if (isBook) {
    groups.push({ key: "statuses", label: "Status", options: counts(bookLive, Object.entries(STATUS_LABEL), (b, k) => String(b.status) === k) },
      { key: "forms", label: "Form", options: counts(bookLive, Object.entries(FORM_LABEL), (b, k) => b.form === k) },
      { key: "classes", label: "Fiction / Nonfiction", options: counts(bookLive, Object.entries(CLASSIFICATION_LABEL), (b, k) => b.classification === k) });
  } else if (watch.length) {
    groups.push({ key: "statuses", label: "Watch status", options: counts(mediaLive, watch.map((s) => [s, WATCH_STATUS_LABEL[s]]), (m, s) => hasWatchStatus(m, s as WatchStatus)) });
  }
  const genres = genreOptions(isBook ? bookLive : mediaLive);
  if (genres.length && q.unit !== "item") groups.push({ key: "genres", label: "Genre", options: genres });
  const total = isBook ? bookLive.length : mediaLive.length;
  return { revision, collections: collectionOptions(me, booksSnapshot().books.length, imports.length).filter((c) => collectionUnits(c).every((u) => appUnits().includes(u))), imports, sorts, groups, total,
    matches: result.length, removed: (isBook ? books.length : media.length) - total,
    next: q.offset + q.limit < result.length ? q.offset + q.limit : null,
    rows: result.slice(q.offset, q.offset + q.limit).map((r) => isBook ? bookRow(r as Book) : mediaRow(r as MediaItem)) };
}

const metadata = (fields: [string, string | number | null | undefined][]) => fields.flatMap(([label, value]) => value == null || value === "" ? [] : [{ label, value: String(value) }]);
const bookDate = (date: string | null) => date?.slice(0, 10);
export async function libraryDetail(args: unknown) {
  const q = parse(detailSchema, args);
  const { check } = await account();
  const { books, media } = await itemsFor(q, check);
  const b = books.find((b) => b.id === q.id);
  if (b) return { row: bookRow(b), fields: metadata([["Status", STATUS_LABEL[b.status]], ["Pages", b.pages], ["Released", b.releaseYear], ["Rating", b.rating], ["Added", bookDate(b.dateAdded)], ["Last read", bookDate(b.lastRead)], ["Genres", b.genres.join(", ")], ["Tags", b.tags.slice(0, 12).join(", ")], ["Series", b.series.map((s) => `${s.name}${s.position == null ? "" : ` #${s.position}`}`).join(" · ")]]),
    book: { form: b.form, classification: b.classification, formSource: b.formSource, classificationSource: b.classificationSource, labels: b.labels,
      forms: Object.entries(FORM_LABEL).map(([key, label]) => ({ key, label })), classes: Object.entries(CLASSIFICATION_LABEL).map(([key, label]) => ({ key, label })) } };
  const m = media.find((m) => m.id === q.id);
  if (!m) throw new BridgeError("not_found", "This item is no longer in your library.");
  const parent = unitSpec(m.unit).parent;
  const { times, first, last } = copyForUnit(m.unit);
  return { row: mediaRow(m), fields: metadata([["Source", sourceSpec(m.source).label], [copyForUnit(parent).One, parent ? m.show?.name : null], ["Season", m.seasonNumber === 0 ? "Specials" : m.seasonNumber], ["Episode", m.episodeNumber], ["Released", m.releaseYear], [times, m.source === "import" ? null : m.plays], [first, bookDate(m.firstWatched)], [last, bookDate(m.lastWatched)], ["Rating", m.rating ? `${m.rating} / ${m.ratingMax}` : null], ["Watchlist", m.watchlisted ? (m.watchlistedAt ? `Since ${bookDate(m.watchlistedAt)}` : "On your watchlist") : null], ["Aired episodes watched", m.airedRegular && m.watchedRegular != null ? `${m.watchedRegular} of ${m.airedRegular}` : null], ["Genres", m.genres.join(", ")]]), book: null };
}

export async function updateBooks(args: unknown) {
  const { ids, change } = parse(updateSchema, args);
  const { check } = await account();
  const { books } = await itemsFor({ unit: "book" }, check);
  const keyset = new Set(ids), selected = books.filter((b) => keyset.has(b.id));
  if (selected.length !== keyset.size) throw new BridgeError("not_found", "Some of those books are no longer in your library.");
  const save = (bookIds: number[], fields: object) => { check(); return patch("/api/library", { bookIds, patch: fields }); };
  try {
    if (change.kind === "label") {
      const groups = groupLabelUpdates(selected, change.value);
      for (const [labels, bookIds] of groups) await save(bookIds, { labels: JSON.parse(labels) });
    } else await save([...keyset], { [change.kind]: change.value });
  } finally {
    check();
    await reloadLibrary();
  }
  check();
  return null;
}
