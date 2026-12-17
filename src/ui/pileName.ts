import type { Clause, Grouping, RuleGroup, Unit } from "@/domain/types";
import type { Lookup } from "./Rules";

const MAX_NAME = 80;
const clean = (value: string) => value.trim().replace(/\s+/gu, " ");

export function boundedName(value: string, fallback: string): string {
  let name = clean(value) || clean(fallback);
  if (name.length > MAX_NAME) {
    const last = name.charCodeAt(MAX_NAME - 1);
    name = name.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_NAME - 1 : MAX_NAME).trimEnd();
  }
  return name;
}

/** Only name positive constraints that apply to every member, and avoid ambiguous repeated fields. */
function collect(rule: RuleGroup, fields: Map<Clause["field"], Clause | null>) {
  if (rule.mode === "not" || (rule.mode === "any" && rule.children.length !== 1)) return;
  for (const child of rule.children) {
    if ("children" in child) collect(child, fields);
    else fields.set(child.field, fields.has(child.field) ? null : child);
  }
}

const NOUN: Record<Unit, string> = { book: "Books", movie: "Movies", show: "TV Shows", season: "TV Seasons", episode: "TV Episodes", item: "Items" };
const FORMS: Record<string, string> = { novel: "Novels", novella: "Novellas", short_story: "Short Stories", collection: "Collections", graphic_novel: "Graphic Novels", poetry: "Poetry" };
const WATCH: Record<string, [string, string]> = {
  watched: ["Watched", ""], unwatched: ["Unwatched", ""], rated: ["Rated", ""],
  watchlist: ["", "on My Watchlist"], inProgress: ["", "in Progress"], caughtUp: ["", "Caught Up"],
};
const READING: Record<number, string> = { 1: "to Read", 2: "I’m Reading", 4: "on Hold", 5: "I Didn’t Finish", 6: "I Ignored" };
const titleWords = (s: string) => clean(s).replace(/(^|[\s-])(\p{Ll})/gu, (_, gap: string, ch: string) => gap + ch.toUpperCase());
const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
const withNoun = (label: string, noun: string) => {
  const lower = label.toLowerCase(), tail = noun.toLowerCase();
  return lower === tail || lower.endsWith(` ${tail}`) ? label : join(label, noun);
};
const only = <T>(values: readonly T[]) => values.length === 1 ? values[0] : undefined;
const known = <T>(map: Record<string, T>, key: string): T | undefined => Object.hasOwn(map, key) ? map[key] : undefined;

export function suggestPileName(unit: Unit, rule: RuleGroup, grouping: Grouping, lookup: Lookup): string {
  const fields = new Map<Clause["field"], Clause | null>();
  collect(rule, fields);
  const values = (field: Clause["field"]): readonly (string | number)[] => {
    const c = fields.get(field);
    return c && (c.op === "in" || c.op === "any" || c.op === "all") && "values" in c ? c.values : [];
  };
  const words = (field: Clause["field"]) => values(field).flatMap((v) => typeof v === "string" && clean(v) ? [clean(v)] : []);
  const lookupName = (field: Clause["field"], map?: Map<number, string>) => {
    const id = only(values(field));
    return typeof id === "number" ? clean(map?.get(id) ?? "") : "";
  };

  let noun = NOUN[unit];
  if (unit === "book") {
    const forms = words("form");
    noun = grouping.series === "group" ? "Book Series"
      : forms.length === 2 && forms.includes("short_story") && forms.includes("collection") ? "Short Stories"
      : (known(FORMS, only(forms) ?? "") ?? noun);
  }
  const genres = words("genre");
  const genre = genres.length <= 2 ? genres.map(titleWords).join(" & ") : "";
  const show = unit === "season" || unit === "episode" ? lookupName("showId", lookup.shows) : "";
  const classification = unit === "book" ? only(words("classification")) : undefined;
  const subject = show ? withNoun(show, unit === "season" ? "Seasons" : "Episodes") : noun;
  let described = genre ? withNoun(genre, subject) : subject;
  if (!genres.length && !show) {
    if (classification === "fiction" || classification === "nonfiction") described = withNoun(titleWords(classification), noun);
    else {
      const author = unit === "book" ? only(words("author")) : undefined;
      const collection = unit === "book" ? lookupName("series", lookup.series) || lookupName("list", lookup.lists) : "";
      const tag = only(words("tag")) || only(words("label"));
      described = author ? `${noun} by ${author}` : withNoun(collection || (tag ? titleWords(tag) : ""), noun);
    }
  }
  const watch = fields.get("watchStatus");
  const status = watch?.op === "any" ? known(WATCH, only(watch.values) ?? "") : undefined;
  const read = only(values("status"));
  const reading = unit === "book" && typeof read === "number" ? READING[read] : undefined;
  const year = fields.get("releaseYear");
  const exactYear = year?.op === "range" && "min" in year && year.min != null && year.min === year.max ? String(year.min) : "";
  const prefix = status?.[0] ?? (reading ? "" : exactYear);
  const suffix = status?.[1] ?? reading ?? "";
  return [join(prefix, described, suffix), described, join(prefix, noun, suffix), noun].find((name) => name.length <= MAX_NAME)!;
}
