// RSS 2.0 and Atom, parsed in the browser. Only metadata is read: never content, descriptions or
// enclosures. Errors and warnings carry counts, never values from the file.

import { ImportFileError } from "@/client/import";
import { canonicalFeedUrl, durationSeconds, feedDate, hasFeedToken, safeText, withoutProse, type FeedEntry } from "@/domain/feed";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ROWS, importImageUrl } from "@/domain/import";

const MAX_DEPTH = 64;
const ATOM = "http://www.w3.org/2005/atom";
const ITUNES = "http://www.itunes.com/dtds/podcast-1.0.dtd";
const DC = "http://purl.org/dc/elements/1.1/";

/** The root of a size- and depth-limited XML document without a DOCTYPE, or an `ImportFileError`. */
export function readXml(text: string): Element {
  if (text.length > IMPORT_MAX_FILE_BYTES || new TextEncoder().encode(text).length > IMPORT_MAX_FILE_BYTES)
    throw new ImportFileError(`This file is larger than ${IMPORT_MAX_FILE_BYTES / (1024 * 1024)} MB.`);
  const s = text.trimStart();
  // A DOCTYPE can only sit in the prolog; the same words later (say, in CDATA) are just text.
  const misc = /\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->/y;
  let at = 0;
  while (misc.test(s)) at = misc.lastIndex;
  if (/^<!DOCTYPE/i.test(s.slice(at, at + 9))) throw new ImportFileError("Files with a DOCTYPE can't be read.");
  const doc = new DOMParser().parseFromString(s, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new ImportFileError("This file isn't valid XML.");
  const stack: [Element, number][] = [[doc.documentElement, 1]];
  while (stack.length) {
    const [el, depth] = stack.pop()!;
    if (depth > MAX_DEPTH) throw new ImportFileError("This file is nested too deeply.");
    for (const c of el.children) stack.push([c, depth + 1]);
  }
  return doc.documentElement;
}

/** Direct children by local name and lowercased namespace. */
export const kids = (el: Element, name: string, ns: string | null = null) =>
  [...el.children].filter((c) => c.localName === name && (c.namespaceURI?.toLowerCase() ?? null) === ns);

const value = (el: Element, name: string, ns: string | null = null) => kids(el, name, ns)[0]?.textContent?.trim() ?? "";

function titleOf(el: Element, ns: string | null): string | null {
  const t = kids(el, "title", ns)[0];
  const raw = t?.textContent ?? "";
  // Inert parse: resolves the markup and entities of an HTML title without running anything.
  return safeText(t?.getAttribute("type") === "html" ? (new DOMParser().parseFromString(raw, "text/html").body.textContent ?? "") : raw);
}

function authorOf(el: Element, atom: boolean): string | null {
  const rss = value(el, "author");
  // RSS wants an email address here, optionally followed by "(Name)".
  const named = rss.includes("@") ? (/\(([^()]*)\)$/.exec(rss)?.[1] ?? "") : rss;
  const all = atom ? kids(el, "author", ATOM).map((a) => value(a, "name", ATOM)) : [value(el, "author", ITUNES), value(el, "creator", DC), named];
  return all.map(safeText).find((a) => a != null) ?? null;
}

/** An absolute http(s) link without credentials, or null. */
function webLink(raw: string, base: string | null): string | null {
  if (!raw) return null;
  try {
    const href = new URL(raw, base ?? undefined).href;
    return canonicalFeedUrl(href) ? href : null;
  } catch {
    return null;
  }
}

const atomLink = (el: Element, rel: string) => {
  const links = kids(el, "link", ATOM).filter((l) => (l.getAttribute("rel") || "alternate") === rel);
  return (links.find((l) => l.getAttribute("type") === "text/html") ?? links[0])?.getAttribute("href") ?? "";
};

/** Art anyone can load over https. Its path may look random, but parameters like a token may be one listener's. */
function imageOf(el: Element, ...more: string[]): { image?: string } {
  for (const raw of [kids(el, "image", ITUNES)[0]?.getAttribute("href"), ...more]) {
    const image = importImageUrl(raw);
    if (image && !hasFeedToken(`https://image.example/${new URL(image).search}`)) return { image };
  }
  return {};
}

/** `updated`: the feed says only when it last changed, not when it was published. */
export type FeedItem = FeedEntry<{ date: string | null; updated?: true; link: string | null; duration: number | null; image?: string }>;
/** `scope` is what item ids belong to: the feed's address, or what it says about itself. */
export type ParsedFeed = { scope: string; title: string | null; image?: string; items: FeedItem[]; duplicates: number; skipped: number; warnings: string[] };

/** A feed's items. `name` is the item title and `subtitle` its author. */
export function parseFeed(text: string, feedUrl: string | null): ParsedFeed {
  const root = readXml(withoutProse(text));
  const atom = root.localName === "feed" && root.namespaceURI?.toLowerCase() === ATOM;
  const head = atom ? root : root.localName === "rss" ? kids(root, "channel")[0] : undefined;
  if (!head) throw new ImportFileError("This isn't an RSS 2.0 or Atom feed.");
  const ns = atom ? ATOM : null;
  const entries = kids(head, atom ? "entry" : "item", ns);
  if (entries.length > IMPORT_MAX_ROWS) throw new ImportFileError(`This feed has more than ${IMPORT_MAX_ROWS.toLocaleString("en-US")} items.`);

  const base = feedUrl ? canonicalFeedUrl(feedUrl) : null;
  // GUIDs are only unique within their feed. Without its address, use what the feed says about itself.
  const scope = base ?? (canonicalFeedUrl(atomLink(head, "self")) || (atom ? value(head, "id", ATOM) : canonicalFeedUrl(value(head, "link"))) || "");
  const feedAuthor = authorOf(head, atom);

  const items = new Map<string, FeedItem>();
  let duplicates = 0;
  let conflicts = 0;
  let skipped = 0;
  let unscoped = false;
  for (const el of entries) {
    const id = value(el, atom ? "id" : "guid", ns);
    const permalink = !atom && kids(el, "guid")[0]?.getAttribute("isPermaLink") !== "false" && /^https?:/i.test(id);
    const link = webLink(atom ? atomLink(el, "alternate") : value(el, "link"), base) ?? (permalink ? webLink(id, null) : null);
    const identity = id ? JSON.stringify([scope, id]) : link && canonicalFeedUrl(link);
    if (!identity) {
      skipped++;
      continue;
    }
    const name = titleOf(el, ns);
    const seen = items.get(identity);
    if (seen) {
      duplicates++;
      if (seen.name !== name) conflicts++;
      continue;
    }
    if (id && !scope) unscoped = true;
    const published = atom ? value(el, "published", ATOM) : value(el, "pubDate") || value(el, "date", DC);
    const updated = !published && atom ? value(el, "updated", ATOM) : "";
    items.set(identity, {
      identity,
      name,
      subtitle: authorOf(el, atom) ?? feedAuthor,
      facets: {
        date: feedDate(published || updated),
        ...(updated ? { updated: true as const } : {}),
        link,
        duration: durationSeconds(value(el, "duration", ITUNES)) || null,
        ...imageOf(el),
      },
    });
  }

  const list = [...items.values()];
  const untitled = list.filter((i) => i.name == null).length;
  const warnings: string[] = [];
  if (skipped) warnings.push(`Skipped items without an id or link: ${skipped}`);
  if (conflicts) warnings.push(`Repeats with a different title, only the first kept: ${conflicts}`);
  if (untitled) warnings.push(`Items without a usable title: ${untitled}`);
  if (unscoped) warnings.push("The feed doesn't give its address, so item ids may match items from other feeds.");
  const picture = kids(head, "image")[0];
  return { scope, title: titleOf(head, ns), ...imageOf(head, picture ? value(picture, "url") : ""), items: list, duplicates, skipped, warnings };
}
