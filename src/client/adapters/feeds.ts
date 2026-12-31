import { canonicalFeedUrl, feedAddressProblem } from "@/domain/feed";
import { originalLink } from "@/domain/itemDetails";
import { withSuffix } from "@/domain/rollup";
import type { FetchedFeed, FeedValidators } from "@/server/feed-fetch";
import { ApiError, post } from "../api";
import { keepFeed, keptFeed } from "../feedCache";
import { parseFeed, type FeedItem, type ParsedFeed } from "../feed-xml";
import { fileKind, ImportFileError } from "../import";
import type { FilterDef, ImportAdapter, ImportDocument, PreviewRow } from "../importAdapters";
import { currentMe } from "../library";
import { addListening, detectListeningColumns, listeningFromSheet, type Listening, type ListeningColumns, type ListeningRow, type ListeningStatus } from "../listening";
import { parseOpml, type Opml } from "../opml";
import { articleLink, detectSavedColumns, savedFromSheet, type SavedColumns } from "../saved-articles";

type FeedData = { opml: Opml } | { feed: ParsedFeed };
const data = (d: ImportDocument) => d.data as FeedData | undefined;
const opmls = (docs: ImportDocument[]) => docs.flatMap((d) => { const x = data(d); return x && "opml" in x ? [x.opml] : []; });
const feeds = (docs: ImportDocument[]) => docs.flatMap((d) => { const x = data(d); return x && "feed" in x ? [{ feed: x.feed, title: x.feed.title, source: d.source }] : []; });

async function readXmlFile(file: File): Promise<FeedData | null> {
  if (!/\.(opml|xml|rss|atom)$/i.test(file.name)) return null;
  const text = await file.text();
  return /<opml[\s>]/i.test(text.slice(0, 2000)) ? { opml: parseOpml(text) } : { feed: parseFeed(text, null) };
}

const UNREAD = "That feed couldn't be read. Try again.";

/** Ask SwipeSort's server for a public feed, or whether it changed since you last did. */
async function lookUp(address: string): Promise<ParsedFeed> {
  const account = currentMe()?.account.id;
  const kept = () => (account ? keptFeed(account, address) : null);
  const ask = (since?: FeedValidators) => post<FetchedFeed>("/api/feeds", { url: address, ...(since ? { since } : {}) });
  let r = await ask((await kept())?.since);
  if (r.notModified) {
    // Signing out in another tab forgets it meanwhile.
    const same = await kept();
    if (same) {
      await keepFeed(account!, address, same);
      return same.feed;
    }
    r = await ask();
  }
  if (r.notModified) throw new ImportFileError(UNREAD);
  const { text, ...since } = r;
  const feed = parseFeed(text, address);
  if (account && (since.etag || since.lastModified)) await keepFeed(account, address, { feed, since });
  return feed;
}

/** Called only for a feed you chose. A private address isn't even sent to our own server. */
async function readRemote(url: string): Promise<ImportDocument & { source: string }> {
  const problem = feedAddressProblem(url);
  if (problem) throw new ImportFileError(problem);
  const address = canonicalFeedUrl(url)!;
  try {
    const feed = await lookUp(address);
    return { name: feed.title ?? "Untitled feed", sheet: null, header: false, mapping: {}, data: { feed } satisfies FeedData, source: address };
  } catch (e) {
    throw e instanceof ApiError ? new ImportFileError(e.message) : e;
  }
}

/** Feeds whose items can be looked up: those you added by address, then your public subscriptions. */
function remotes(docs: ImportDocument[]) {
  const read = new Map(feeds(docs).flatMap((f) => (f.source ? [[f.source, f] as const] : [])));
  const listed = new Map(opmls(docs).flatMap((o) => o.feeds).filter((f) => !f.facets.tokenized).map((f) => [f.identity, f.name]));
  const urls = [...[...read.keys()].filter((u) => !listed.has(u)), ...listed.keys()];
  return urls.map((url) => ({ url, label: listed.get(url) ?? read.get(url)?.title ?? "Untitled feed", items: read.get(url)?.feed.items.length }));
}

/** Everything in your subscription lists is in one of these counts, so nothing goes missing quietly. */
function subscriptionSummary(docs: ImportDocument[], failed: number): string | null {
  const all = opmls(docs);
  if (!all.length) return null;
  const urls = all.flatMap((o) => o.feeds.map((f) => f.identity));
  const listed = new Set(urls);
  const n = (x: number) => x.toLocaleString();
  const read = feeds(docs).filter((f) => f.source && listed.has(f.source)).length;
  const twice = all.reduce((sum, o) => sum + o.duplicates, urls.length - listed.size);
  const parts: [number, string][] = [[twice, "listed twice"], [all.reduce((sum, o) => sum + o.skipped, 0), "without a usable address"], [read, "read"], [failed, "failed"]];
  return `${[`${count(listed.size, "feed", "feeds")} listed`, ...parts.filter(([x]) => x).map(([x, what]) => `${n(x)} ${what}`)].join(", ")}.`;
}

const UNTITLED = "Your file has no title for this one. Give it a name.";
const named = (name: string | null, fallback: string) => (name ? { name } : { name: fallback, flag: UNTITLED });
const DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
/** When something came out, as every device would write it. Not when it last changed. */
const publishedOn = (f: { date: string | null; updated?: true }) => (f.date && !f.updated ? DAY.format(new Date(f.date)) : null);
/** Whatever is known, cutting the names before the facts. */
function lineOf(names: (string | null)[], facts: (string | null)[]): string | null {
  const [name, fact] = [names, facts].map((l) => l.filter(Boolean).join(" · "));
  return withSuffix(name, name && fact ? ` · ${fact}` : fact) || null;
}
/** The feeds the items come from, to know a newer version by when it shares none of them. */
const sourcesOf = (docs: ImportDocument[]) => [...new Set(feeds(docs).flatMap((f) => f.feed.scope || []))];

const articleRow = (i: { identity: string; name: string | null; subtitle: string | null; facets: Pick<FeedItem["facets"], "date" | "updated" | "link"> }, publication: string | null): PreviewRow => {
  const originalUrl = originalLink(i.facets.link);
  return {
    identity: `item:${i.identity}`,
    ...named(i.name, "Untitled article"),
    subtitle: lineOf([publication, i.subtitle !== publication ? i.subtitle : null], [publishedOn(i.facets)]),
    ...(originalUrl ? { details: { originalUrl } } : {}),
    facets: { publication, date: i.facets.date?.slice(0, 10) ?? null },
  };
};

/** The values given exactly once: one that many items share says nothing about which. */
function once(values: (string | null)[]): string[] {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].flatMap(([v, n]) => (n === 1 ? v : []));
}

function subscriptions(docs: ImportDocument[], untitled: string): PreviewRow[] {
  const seen = new Map<string, PreviewRow>();
  for (const f of opmls(docs).flatMap((o) => o.feeds)) {
    if (!seen.has(f.identity)) seen.set(f.identity, { identity: `feed:${f.identity}`, ...named(f.name, untitled), subtitle: null, facets: { folder: f.facets.folders.map((p) => p.join(" / ")).filter(Boolean) } });
  }
  return [...seen.values()];
}

function notesOf(docs: ImportDocument[]): string[] {
  const all = opmls(docs);
  const hidden = all.flatMap((o) => o.feeds).filter((f) => f.facets.tokenized).length;
  return [
    ...(hidden ? [`${hidden} ${hidden === 1 ? "address looks" : "addresses look"} private to you. They stay on this device and can't be looked up.`] : []),
    ...all.flatMap((o) => o.warnings),
    ...feeds(docs).flatMap((f) => f.feed.warnings.map((w) => `${f.title ?? "Untitled feed"}: ${w}`)),
  ];
}

const ACCEPT =
  ".opml,.xml,.rss,.atom,text/x-opml,application/rss+xml,application/atom+xml,application/xml,text/xml,.csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const FOLDER: FilterDef = { facet: "folder", label: "Folder", kind: "choice" };
const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const feedsAdapter: ImportAdapter = {
  id: "feeds",
  label: "Blogs and articles",
  hint: "The OPML file your reader exports, a saved RSS or Atom feed, or a spreadsheet of saved articles. Rank the feeds to decide what to keep, or their articles. Nothing is unsubscribed, and feed addresses and folders stay on this device.",
  accept: ACCEPT,
  multiple: true,
  // A feed lists only its latest items: an article that dropped off it isn't gone.
  keepsMissing: true,
  fields: [
    { key: "title", label: "Title", required: true },
    { key: "link", label: "Link" },
    { key: "publication", label: "Publication" },
    { key: "author", label: "Author" },
    { key: "date", label: "Date published" },
  ],
  detect: (headers) => detectSavedColumns(headers),
  readDocument: async (file) => (await readXmlFile(file)) ?? (fileKind(file.name) ? null : Promise.reject(new ImportFileError("Choose an .opml, .xml, .rss, .atom, .csv, .tsv or .xlsx file."))),
  remote: { label: "Get articles", list: remotes, read: readRemote, summary: subscriptionSummary },
  parse(docs, selection) {
    const subs = subscriptions(docs, "Untitled feed");
    const kind = selection.choices.kind ?? (subs.length ? "feeds" : "articles");
    const seen = new Set<string>();
    const articles = feeds(docs).flatMap((f) =>
      f.feed.items.flatMap((i): PreviewRow[] => {
        if (seen.has(i.identity)) return [];
        seen.add(i.identity);
        return [articleRow(i, f.title)];
      }),
    );
    // A saved article is also a feed's only by its address, and the feed's item is the one to keep.
    const saved = docs.flatMap((d) => (d.sheet ? [savedFromSheet(d.sheet, d.header, d.mapping as SavedColumns)] : []));
    const links = new Set(feeds(docs).flatMap((f) => once(f.feed.items.map((i) => articleLink(i.facets.link)))));
    let both = 0;
    for (const i of saved.flatMap((s) => s.rows)) {
      if (seen.has(i.identity)) continue;
      seen.add(i.identity);
      if (links.has(i.identity)) both++;
      else articles.push(articleRow(i, i.facets.publication));
    }
    const isFeeds = kind === "feeds";
    return {
      rows: isFeeds ? subs : articles,
      choices: [{ key: "kind", label: "Rank", value: kind, options: [{ value: "feeds", label: `Feeds (${subs.length.toLocaleString()})` }, { value: "articles", label: `Articles (${articles.length.toLocaleString()})` }] }],
      filters: isFeeds ? [FOLDER] : [{ facet: "publication", label: "Publication", kind: "choice" }, { facet: "date", label: "Published", kind: "date" }],
      suggestions: [],
      summary: isFeeds ? count(subs.length, "feed", "feeds") : count(articles.length, "article", "articles"),
      notes: [...notesOf(docs), ...saved.flatMap((s) => s.warnings), ...(both ? [`Saved articles that are also in a feed, counted once: ${both}`] : [])],
      errors: !isFeeds && !articles.length ? ["No articles yet. Get them for a feed above, or add its saved file or a list of saved articles."] : [],
      questions: isFeeds ? ["Which would you rather keep?"] : ["Which did you get more out of?"],
      name: isFeeds ? "Feeds" : "Articles",
      ...(isFeeds ? {} : { sources: sourcesOf(docs) }),
    };
  },
};

const STATUS: Record<ListeningStatus, string> = { played: "Finished", partial: "Started", unplayed: "Not played", unknown: "Not known" };
const fold = (s: string | null) => (s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Show art by its feed's address and by the show's title; a title two feeds share is nobody's. */
function artOf(docs: ImportDocument[]) {
  const byFeed = new Map<string, string>();
  const byTitle = new Map<string, string | undefined>();
  for (const { feed } of feeds(docs)) {
    const title = fold(feed.title);
    if (feed.image) byFeed.set(feed.scope, feed.image);
    byTitle.set(title, byTitle.has(title) && byTitle.get(title) !== feed.image ? undefined : feed.image);
  }
  return { byFeed, byTitle };
}
const withImage = (imageUrl: string | undefined) => (imageUrl ? { imageUrl } : {});

/** Known by address in a subscription list, else by title. Not by podcast:guid: a list doesn't have it, so a show would become another one once its feed is read. */
function showRows(docs: ImportDocument[], heard: ListeningRow[]): PreviewRow[] {
  const art = artOf(docs);
  const subs = subscriptions(docs, "Untitled show");
  const own = new Set(once(subs.map((s) => fold(s.name))));
  const identities = new Set(subs.map((s) => s.identity));
  const isListed = (f: { feed: ParsedFeed }) => identities.has(`feed:${f.feed.scope}`);
  const rows = subs.map((s) => ({ ...s, ...withImage(art.byFeed.get(s.identity!.slice("feed:".length)) ?? (own.has(fold(s.name)) ? art.byTitle.get(fold(s.name)) : undefined)) }));
  // A feed can call itself something other than your list does; it is still that show.
  const titles = new Set([...subs.map((s) => fold(s.name)), ...feeds(docs).filter(isListed).map((f) => fold(f.title))]);
  const inSheets = docs.flatMap((d) => (d.sheet && d.mapping.episode == null && d.mapping.show != null ? d.sheet.rows.slice(d.header ? 1 : 0).map((r) => r[d.mapping.show!]?.trim() || null) : []));
  for (const name of [...heard.map((r) => r.subtitle), ...feeds(docs).filter((f) => !isListed(f)).map((f) => f.title), ...inSheets]) {
    if (!name || titles.has(fold(name))) continue;
    titles.add(fold(name));
    rows.push({ identity: `show:${fold(name)}`, name: name.slice(0, 200), subtitle: null, ...withImage(art.byTitle.get(fold(name))), facets: { folder: [] } });
  }
  return rows;
}

type Episode = { identity: string; name: string | null; show: string | null; day: string | null; published: string | null; seconds: number | null; image?: string; listened: string | null; status: ListeningStatus; flag?: string };

function episodeRow(e: Episode): PreviewRow {
  const minutes = e.seconds == null ? null : Math.max(1, Math.round(e.seconds / 60));
  return {
    identity: e.identity,
    ...named(e.name, "Untitled episode"),
    // When you listened is a fact to filter by, and never on the card.
    subtitle: lineOf([e.show], [e.day, minutes == null ? null : `${minutes} min`]),
    ...withImage(e.image),
    ...(e.flag ? { flag: e.flag } : {}),
    facets: { show: e.show, published: e.published?.slice(0, 10) ?? null, listened: e.listened?.slice(0, 10) ?? null, status: e.status, minutes },
  };
}

/**
 * The history says what you did with an episode, the feed what it is: one item for both when its title
 * can only mean one episode of the show. A rerun shares it, so then the history stays an item of its own.
 */
function episodeRows(docs: ImportDocument[], heard: ListeningRow[]): { rows: PreviewRow[]; ambiguous: number } {
  const art = artOf(docs);
  const at = (show: string | null, title: string | null) => JSON.stringify([fold(show), fold(title)]);
  const episodes = new Map<string, Episode>();
  const byTitle = new Map<string, Episode[]>();
  for (const f of feeds(docs))
    for (const i of f.feed.items) {
      // A saved copy of a feed and the feed itself can have two addresses, but not two of one episode.
      const id = JSON.stringify([at(f.title, i.name), i.identity.startsWith("[") ? (JSON.parse(i.identity) as string[])[1] : i.identity]);
      if (episodes.has(id)) continue;
      const e: Episode = { identity: `item:${i.identity}`, name: i.name, show: f.title, day: publishedOn(i.facets), published: i.facets.date, seconds: i.facets.duration, image: i.facets.image ?? f.feed.image, listened: null, status: "unknown" };
      episodes.set(id, e);
      if (!i.name) continue;
      const same = byTitle.get(at(f.title, i.name));
      if (same) same.push(e);
      else byTitle.set(at(f.title, i.name), [e]);
    }
  const only = new Set(once(heard.map((r) => at(r.subtitle, r.name))));
  const rest: Episode[] = [];
  let ambiguous = 0;
  for (const r of heard) {
    const key = at(r.subtitle, r.name);
    const known = byTitle.get(key) ?? [];
    if (known.length === 1 && only.has(key)) {
      Object.assign(known[0], { listened: r.facets.date, status: r.facets.status, seconds: known[0].seconds ?? r.facets.duration });
      continue;
    }
    if (known.length) ambiguous++;
    rest.push({ identity: `heard:${r.identity}`, name: r.name, show: r.subtitle, day: null, published: null, seconds: r.facets.duration, image: art.byTitle.get(fold(r.subtitle)), listened: r.facets.date, status: r.facets.status, ...(known.length ? { flag: "This title fits more than one episode here, so your listening isn't matched to one of them." } : {}) });
  }
  const all = [...episodes.values()];
  return { rows: [...all.filter((e) => e.name), ...rest, ...all.filter((e) => !e.name)].map(episodeRow), ambiguous };
}

/** One row per episode over every history file. */
function heardIn(history: Listening[]): ListeningRow[] {
  const rows = new Map<string, ListeningRow>();
  for (const r of history.flatMap((h) => h.rows)) {
    const seen = rows.get(r.identity);
    if (seen) addListening(seen.facets, r.facets);
    else rows.set(r.identity, r);
  }
  return [...rows.values()];
}

export const podcastsAdapter: ImportAdapter = {
  id: "podcasts",
  label: "Podcasts",
  hint: "The OPML file your podcast app exports, a listening history as a spreadsheet, or a saved feed. Rank shows or episodes. Subscribing isn't counted as listening, and no audio is ever loaded.",
  accept: ACCEPT,
  multiple: true,
  keepsMissing: true,
  fields: [
    { key: "show", label: "Show", required: true },
    { key: "episode", label: "Episode" },
    { key: "status", label: "Status" },
    { key: "date", label: "Date listened" },
    { key: "position", label: "Position" },
    { key: "duration", label: "Length" },
  ],
  detect: (headers) => detectListeningColumns(headers),
  readDocument: readXmlFile,
  remote: { label: "Get episodes", list: remotes, read: readRemote, summary: subscriptionSummary },
  parse(docs, selection) {
    const history: Listening[] = docs.flatMap((d) => (d.sheet && d.mapping.episode != null ? [listeningFromSheet(d.sheet, d.header, d.mapping as ListeningColumns)] : []));
    const heard = heardIn(history);
    const shows = showRows(docs, heard);
    const { rows: list, ambiguous } = episodeRows(docs, heard);
    const kind = selection.choices.kind ?? (opmls(docs).length || !list.length ? "shows" : "episodes");
    const isShows = kind === "shows";
    return {
      rows: isShows ? shows : list,
      choices: [{ key: "kind", label: "Rank", value: kind, options: [{ value: "shows", label: `Shows (${shows.length.toLocaleString()})` }, { value: "episodes", label: `Episodes (${list.length.toLocaleString()})` }] }],
      filters: isShows
        ? [FOLDER]
        : [
            { facet: "status", label: "Listened", kind: "choice", labels: STATUS },
            { facet: "show", label: "Show", kind: "choice" },
            { facet: "listened", label: "Date listened", kind: "date" },
            { facet: "published", label: "Published", kind: "date" },
            { facet: "minutes", label: "Length, minutes", kind: "number" },
          ],
      suggestions: [],
      summary: isShows ? count(shows.length, "show", "shows") : count(list.length, "episode", "episodes"),
      notes: [...notesOf(docs), ...history.flatMap((h) => h.warnings), ...(ambiguous ? [`Listened episodes whose title fits more than one, left apart: ${ambiguous}`] : [])],
      errors: !isShows && !list.length ? ["No episodes yet. Get them for a show above, or add a listening history."] : [],
      questions: isShows ? ["Which show would you rather keep?"] : ["Which episode did you like more?"],
      name: isShows ? "Podcasts" : "Episodes",
      ...(isShows ? {} : { sources: sourcesOf(docs) }),
    };
  },
};
