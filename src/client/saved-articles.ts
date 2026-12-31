// A list of saved articles from an imported sheet. An article is its address, or without one its title
// in its publication. When it was saved isn't when it came out, so only a publication date is looked for.

import { canonicalFeedUrl, feedDate, safeText, type FeedEntry } from "@/domain/feed";
import { originalLink } from "@/domain/itemDetails";
import { matchKey } from "@/domain/rollup";
import type { Sheet } from "./import";
import { detectColumns, records, type Columns } from "./tasting-import";

export type SavedColumns = Columns<"title" | "link" | "publication" | "author" | "date">;
export type SavedArticle = FeedEntry<{ publication: string | null; link: string | null; date: string | null }>;

const HEADERS: Record<keyof SavedColumns, string[]> = {
  title: ["title", "articletitle", "article", "headline", "name"],
  link: ["url", "link", "articleurl", "articlelink", "resolvedurl", "givenurl", "originalurl", "permalink", "href"],
  publication: ["publication", "publisher", "source", "sitename", "site", "website", "blog", "feed", "feedtitle"],
  author: ["author", "authors", "byline", "writer", "creator"],
  date: ["published", "publisheddate", "datepublished", "publicationdate", "publishdate", "publishedat", "pubdate", "date"],
};
export const detectSavedColumns = (headers: string[]): SavedColumns => detectColumns(headers, HEADERS);

/** The one address of an article, whatever tracking a list or a feed adds to it. */
export const articleLink = (raw: string | null | undefined) => (raw ? canonicalFeedUrl(originalLink(raw) ?? raw) : null);

/** One entry per article, in first-seen order. `name` is the title and `subtitle` the author. */
export function savedFromSheet(sheet: Sheet, header: boolean, mapping: SavedColumns): { rows: SavedArticle[]; warnings: string[] } {
  const rows = new Map<string, SavedArticle>();
  let skipped = 0;
  let duplicates = 0;
  let undated = 0;
  for (const { at } of records(sheet, header, mapping)) {
    const name = safeText(at("title") ?? "");
    const link = articleLink(at("link"));
    if (!name && !link) {
      skipped++;
      continue;
    }
    const identity = link ?? matchKey("saved", at("publication"), at("title"));
    if (rows.has(identity)) {
      duplicates++;
      continue;
    }
    const date = feedDate(at("date") ?? "");
    if (at("date") && !date) undated++;
    rows.set(identity, { identity, name, subtitle: safeText(at("author") ?? ""), facets: { publication: safeText(at("publication") ?? ""), link: at("link") ?? null, date } });
  }
  const warnings: string[] = [];
  if (skipped) warnings.push(`Skipped rows without a usable title or link: ${skipped}`);
  if (duplicates) warnings.push(`Repeated articles merged: ${duplicates}`);
  if (undated) warnings.push(`Dates that couldn't be read: ${undated}`);
  return { rows: [...rows.values()], warnings };
}
