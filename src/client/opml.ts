// OPML subscription lists, parsed in the browser. Feed URLs and folder names are private: they are
// only in `identity` and `facets`, and warnings carry counts alone.

import { kids, readXml } from "@/client/feed-xml";
import { ImportFileError } from "@/client/import";
import { canonicalFeedUrl, hasFeedToken, safeText, type FeedEntry } from "@/domain/feed";
import { IMPORT_MAX_ROWS } from "@/domain/import";

export type OpmlFeed = FeedEntry<{ folders: string[][]; tokenized: boolean }>;
export type Opml = { feeds: OpmlFeed[]; duplicates: number; skipped: number; warnings: string[] };

/** Exporters disagree on the case of `xmlUrl`. */
const attr = (el: Element, name: string) => [...el.attributes].find((a) => a.name.toLowerCase() === name)?.value.trim() ?? "";

/** The feeds in document order, one per canonical URL. `name` is the feed title, or null without one. */
export function parseOpml(text: string): Opml {
  const root = readXml(text);
  const body = root.localName === "opml" ? kids(root, "body")[0] : undefined;
  if (!body) throw new ImportFileError("This isn't an OPML subscription list.");

  const feeds = new Map<string, OpmlFeed>();
  const conflicting = new Set<string>();
  let duplicates = 0;
  let skipped = 0;
  const add = (url: string, name: string | null, path: string[]) => {
    const identity = canonicalFeedUrl(url);
    if (!identity) {
      skipped++;
      return;
    }
    let feed = feeds.get(identity);
    if (feed) {
      duplicates++;
      if (feed.name && name && feed.name !== name) conflicting.add(identity);
      feed.name ??= name;
    } else {
      if (feeds.size === IMPORT_MAX_ROWS) throw new ImportFileError(`This list has more than ${IMPORT_MAX_ROWS.toLocaleString("en-US")} feeds.`);
      feed = { identity, name, subtitle: null, facets: { folders: [], tokenized: hasFeedToken(identity) } };
      feeds.set(identity, feed);
    }
    const { folders } = feed.facets;
    if (path.length && !folders.some((f) => JSON.stringify(f) === JSON.stringify(path))) folders.push(path);
  };
  const walk = (el: Element, path: string[]) => {
    for (const o of kids(el, "outline")) {
      const url = attr(o, "xmlurl");
      // A childless "rss" outline with no address is a broken feed, not an empty folder.
      if (url || (!o.children.length && /^(rss|atom)$/i.test(attr(o, "type")))) add(url, safeText(attr(o, "title")) ?? safeText(attr(o, "text")), path);
      const folder = url ? "" : attr(o, "text") || attr(o, "title");
      walk(o, folder ? [...path, folder] : path);
    }
  };
  walk(body, []);

  const list = [...feeds.values()];
  const untitled = list.filter((f) => f.name == null).length;
  const titles = list.flatMap((f) => (f.name ? [f.name.toLowerCase()] : []));
  const shared = titles.length - new Set(titles).size;
  const warnings: string[] = [];
  if (skipped) warnings.push(`Skipped entries without a usable feed address: ${skipped}`);
  if (duplicates) warnings.push(`Repeated feed addresses merged: ${duplicates}`);
  if (conflicting.size) warnings.push(`Feeds listed under different titles, first kept: ${conflicting.size}`);
  if (untitled) warnings.push(`Feeds without a usable title: ${untitled}`);
  if (shared) warnings.push(`Feeds sharing a title with another, kept apart: ${shared}`);
  return { feeds: list, duplicates, skipped, warnings };
}
