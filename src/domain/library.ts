// Normalizes Hardcover library rows into Books and applies the reader's local corrections.

import type { Book, Classification, CoverImage, Form, Overrides, Provenance, SeriesRef } from "./types";

/** Image hosts we will render. Everything else is dropped rather than proxied or fetched. */
const IMAGE_HOSTS = [/^assets\.hardcover\.app$/, /^storage\.googleapis\.com$/, /(^|\.)hardcover\.app$/, /^covers\.openlibrary\.org$/];

export function safeImageUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (!IMAGE_HOSTS.some((re) => re.test(u.hostname))) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const CATEGORY_FORM: Record<number, Form> = {
  2: "novella",
  3: "short_story",
  4: "graphic_novel",
  5: "other",
  6: "other",
  7: "poetry",
  8: "collection",
  9: "novel",
  10: "novel",
};

const TAG_FORM: Record<string, Form> = {
  novella: "novella",
  novellas: "novella",
  "short story": "short_story",
  "short stories": "short_story",
  "short-stories": "short_story",
  anthology: "collection",
  anthologies: "collection",
  "short story collection": "collection",
  "short story collections": "collection",
  "graphic novel": "graphic_novel",
  "graphic novels": "graphic_novel",
  comics: "graphic_novel",
  manga: "graphic_novel",
  poetry: "poetry",
};

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export function classifyForm(category: number | null, tags: string[]): { form: Form; source: Provenance } {
  if (category != null && CATEGORY_FORM[category]) return { form: CATEGORY_FORM[category], source: "hardcover" };
  const hits = new Set(tags.map(norm).map((t) => TAG_FORM[t]).filter(Boolean));
  if (hits.size === 1) return { form: [...hits][0] as Form, source: "tag" };
  return { form: "unknown", source: "unknown" };
}

export function classifyFiction(tags: string[]): { classification: Classification; source: Provenance } {
  const t = new Set(tags.map(norm));
  const fiction = t.has("fiction");
  const non = t.has("nonfiction") || t.has("non-fiction") || t.has("non fiction");
  if (fiction && !non) return { classification: "fiction", source: "tag" };
  if (non && !fiction) return { classification: "nonfiction", source: "tag" };
  return { classification: "unknown", source: "unknown" };
}

type RawTag = { tag?: unknown; tagSlug?: unknown };

function tagNames(cached: unknown): { genres: string[]; tags: string[] } {
  const genres: string[] = [];
  const tags: string[] = [];
  const take = (arr: unknown, into: string[]) => {
    if (!Array.isArray(arr)) return;
    for (const t of arr as RawTag[]) {
      const name = typeof t === "string" ? t : typeof t?.tag === "string" ? t.tag : null;
      if (name && name.length <= 120 && !into.includes(name)) into.push(name);
    }
  };
  if (cached && typeof cached === "object" && !Array.isArray(cached)) {
    for (const [cat, arr] of Object.entries(cached as Record<string, unknown>)) {
      if (cat.toLowerCase() === "genre") take(arr, genres);
      take(arr, tags);
    }
  } else if (Array.isArray(cached)) take(cached, tags);
  for (const g of genres) if (!tags.includes(g)) tags.push(g);
  return { genres, tags };
}

function authorNames(cached: unknown): string[] {
  if (!Array.isArray(cached)) return [];
  const out: string[] = [];
  for (const c of cached as { author?: { name?: unknown }; contribution?: unknown; name?: unknown }[]) {
    const name = typeof c?.author?.name === "string" ? c.author.name : typeof c?.name === "string" ? c.name : null;
    const role = typeof c?.contribution === "string" ? c.contribution.toLowerCase() : null;
    if (name && (!role || role === "author") && !out.includes(name)) out.push(name);
  }
  if (!out.length) {
    for (const c of cached as { author?: { name?: unknown } }[]) {
      const name = typeof c?.author?.name === "string" ? c.author.name : null;
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out.slice(0, 8);
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const date = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** Raw `user_books` row as selected by the sync query. Every field is treated as untrusted. */
export type RawUserBook = {
  id: number;
  status_id?: unknown;
  rating?: unknown;
  date_added?: unknown;
  first_read_date?: unknown;
  last_read_date?: unknown;
  read_count?: unknown;
  privacy_setting_id?: unknown;
  book?: {
    id?: unknown;
    title?: unknown;
    slug?: unknown;
    pages?: unknown;
    release_year?: unknown;
    book_category_id?: unknown;
    cached_contributors?: unknown;
    cached_tags?: unknown;
    image?: { url?: unknown; color?: unknown; width?: unknown; height?: unknown } | null;
    book_series?: { position?: unknown; featured?: unknown; series?: { id?: unknown; name?: unknown } | null }[] | null;
  } | null;
};

/** Catalog + reading fields of a book, without local overrides or list memberships. */
export type BaseBook = Omit<Book, "lists" | "labels" | "removed">;

export function normalize(row: RawUserBook): BaseBook | null {
  const b = row.book;
  const id = num(b?.id);
  if (!b || id == null) return null;
  const { genres, tags } = tagNames(b.cached_tags);
  const category = num(b.book_category_id);
  const f = classifyForm(category, tags);
  const c = classifyFiction(tags);
  const url = safeImageUrl(b.image?.url);
  const image: CoverImage | null = url
    ? { url, color: typeof b.image?.color === "string" && /^#[0-9a-f]{3,8}$/i.test(b.image.color) ? b.image.color : null, width: num(b.image?.width), height: num(b.image?.height) }
    : null;
  const series: SeriesRef[] = [];
  for (const s of b.book_series ?? []) {
    const sid = num(s?.series?.id);
    const name = str(s?.series?.name);
    if (sid == null || !name || series.some((x) => x.id === sid)) continue;
    series.push({ id: sid, name, position: num(s?.position), featured: s?.featured === true });
  }
  return {
    id,
    userBookId: row.id,
    title: str(b.title) ?? "Untitled",
    slug: str(b.slug),
    authors: authorNames(b.cached_contributors),
    pages: num(b.pages),
    releaseYear: num(b.release_year),
    category,
    form: f.form,
    formSource: f.source,
    classification: c.classification,
    classificationSource: c.source,
    genres,
    tags,
    series,
    image,
    status: num(row.status_id) ?? 0,
    rating: num(row.rating),
    dateAdded: date(row.date_added),
    firstRead: date(row.first_read_date),
    lastRead: date(row.last_read_date),
    readCount: num(row.read_count) ?? 0,
    privacy: num(row.privacy_setting_id) ?? 3,
  };
}

/** Apply local corrections. Overrides always win and are marked as such. */
export function effective(base: BaseBook, overrides: Overrides | null, lists: number[], removed: boolean): Book {
  const o = overrides ?? {};
  return {
    ...base,
    form: o.form ?? base.form,
    formSource: o.form ? "override" : base.formSource,
    classification: o.classification ?? base.classification,
    classificationSource: o.classification ? "override" : base.classificationSource,
    labels: o.labels ?? [],
    lists,
    removed,
  };
}
