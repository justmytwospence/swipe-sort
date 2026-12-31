// Pure helpers shared by the feed, OPML and listening-history parsers.
// `identity` and `facets` can hold private values (feed URLs, tokens, folders, listening dates) and
// stay in the browser; only `name` and `subtitle` are safe to publish.

import { IMPORT_MAX_TEXT } from "./importLimits";

export type FeedEntry<Facets> = { identity: string; name: string | null; subtitle: string | null; facets: Facets };

/** An http(s) URL without credentials or fragment, lowercased scheme and host, no default port; or null. */
export function canonicalFeedUrl(raw: string): string | null {
  const s = raw.trim();
  if (/\s/.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
  u.hash = "";
  return u.href;
}

const SECRET_WORD = /token|auth(?!or)|secret|passw|signature|apikey|^(key|sig|pass|pwd|jwt|session|sid|hash|user|userid|uid|email|member|memberid|subscriber|subscriberid)$/;
const UUID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i;

/** A path segment or query part that looks generated rather than written. */
function random(part: string): boolean {
  if (UUID.test(part)) return true;
  part = part.replace(/\.(xml|rss|atom|json|php)$/i, "");
  const pieces = part.split(/[-_.~+=,: ]+/);
  const long = (p: string) => p.length >= 32 || (p.length >= 16 && /\d/.test(p) && /[a-z]/i.test(p)) || (p.length >= 24 && /[a-z]/.test(p) && /[A-Z]/.test(p));
  // base64url splits into short pieces; unlike a slug, they aren't words and numbers.
  const mixed = part.length >= 16 && /[a-z]/.test(part) && /[A-Z]/.test(part) && /\d/.test(part) && !/[ .]/.test(part) && pieces.some((p) => !/^([A-Z]?[a-z]*|[A-Z]+|\d+)$/.test(p));
  return mixed || pieces.some(long);
}

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** A guess that a feed URL is private to one subscriber. Errs towards true, also for what can't be read. */
export function hasFeedToken(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return true;
  }
  if (u.username || u.password) return true;
  if (u.pathname.split("/").map(decoded).some(random)) return true;
  return [...u.searchParams].some(([name, value]) => {
    const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/);
    return words.some((w) => SECRET_WORD.test(w)) || random(name) || random(value);
  });
}

/** Why an address can't be looked up, or null. */
export function feedAddressProblem(raw: string): string | null {
  const url = canonicalFeedUrl(raw);
  if (!url) return "Enter the feed's address, starting with https://.";
  return hasFeedToken(url) ? "That address looks private to you, so SwipeSort won't send it anywhere. Save the feed and choose the file instead." : null;
}

const URL_LIKE = [
  /:\/\/|\bwww\.\w/i,
  /[^\s@]@[^\s@]+\.[a-z]{2,}/i, // email addresses
  /[\w-]\.[a-z]{2,}\/\S/i, // host/path inside other text
  /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i, // nothing but a host
];

/** Publishable text, at most 200 characters; null when empty or when it holds a URL or email address. */
export function safeText(raw: string): string | null {
  const s = raw.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
  if (!s || URL_LIKE.some((r) => r.test(s.slice(0, 1000)))) return null;
  return s.slice(0, IMPORT_MAX_TEXT).replace(/[\ud800-\udbff]$/, "").trim();
}

/** ISO 8601 from a year-first or month-name date; numeric day/month orders are ambiguous, so null. */
export function feedDate(raw: string): string | null {
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}|\b\d{1,2} [a-z]{3,} \d{2,4}\b|\b[a-z]{3,} \d{1,2},? \d{4}\b/i.test(s)) return null;
  // A day without a time is that day everywhere, not midnight on this device.
  const day = s.includes(":") ? NaN : Date.parse(`${s} UTC`);
  const t = Number.isNaN(day) ? Date.parse(s) : day;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Whole seconds from "754", "12:34" or "1:02:03", or null. */
export function durationSeconds(raw: string): number | null {
  const s = raw.trim();
  let n: number;
  if (/^\d+(\.\d+)?$/.test(s)) n = Math.floor(Number(s));
  else {
    const m = /^(?:(\d+):)?(\d+):([0-5]\d)(?:\.\d+)?$/.exec(s);
    if (!m || (m[1] && Number(m[2]) > 59)) return null;
    n = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return Number.isSafeInteger(n) ? n : null;
}

const PROSE = /<(description|content:encoded|itunes:summary|itunes:subtitle|summary|content|psc:chapters)(?=[\s>])[^<>]*>/g;

/**
 * A feed without the text of its items, which is most of a podcast's: show notes nothing here reads.
 * An element with markup of its own (rather than CDATA or escaped text) is left as it is.
 */
export function withoutProse(xml: string): string {
  let out = "";
  let from = 0;
  PROSE.lastIndex = 0;
  for (let open = PROSE.exec(xml); open; open = PROSE.exec(xml)) {
    if (open[0].endsWith("/>")) continue;
    const close = `</${open[1]}`;
    let at = PROSE.lastIndex;
    for (;;) {
      at = xml.indexOf("<", at);
      if (at < 0) return out + xml.slice(from);
      if (!xml.startsWith("<![CDATA[", at)) break;
      at = xml.indexOf("]]>", at);
      if (at < 0) return out + xml.slice(from);
    }
    if (!xml.startsWith(close, at)) continue;
    out += xml.slice(from, PROSE.lastIndex);
    from = PROSE.lastIndex = at;
  }
  return out + xml.slice(from);
}
