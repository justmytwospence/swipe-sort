// One-click shelf starting points. They only prefill the builder; nothing is created until saved.

import { DEFAULT_QUESTION, defaultConfig, type RuleGroup, type ShelfConfig, type Unit, type WatchStatus } from "./types";
import { isFileUnit } from "./registry";
import { mediaCopy, watchStatusesFor } from "./media";

export type Template = { id: string; name: string; blurb: string; question: string; config: ShelfConfig };

const read: RuleGroup["children"][number] = { field: "status", op: "in", values: [3] };
const all = (...children: RuleGroup["children"]): RuleGroup => ({ kind: "group", mode: "all", children: [read, ...children] });

/** Book starting points (unchanged; their configs carry no unit, which means book). */
export const TEMPLATES: Template[] = [
  { id: "fiction", name: "Fiction", blurb: "Every novel, novella and story you've finished.", question: DEFAULT_QUESTION, config: defaultConfig({ rule: all({ field: "classification", op: "in", values: ["fiction"] }) }) },
  { id: "nonfiction", name: "Nonfiction", blurb: "History, science, memoir and the rest.", question: "Which book taught you more?", config: defaultConfig({ rule: all({ field: "classification", op: "in", values: ["nonfiction"] }) }) },
  { id: "novellas", name: "Novellas", blurb: "Short, sharp, finished in an evening.", question: DEFAULT_QUESTION, config: defaultConfig({ rule: all({ field: "form", op: "in", values: ["novella"] }) }) },
  { id: "short-stories", name: "Short stories", blurb: "Stories and collections.", question: DEFAULT_QUESTION, config: defaultConfig({ rule: all({ field: "form", op: "in", values: ["short_story", "collection"] }) }) },
  { id: "series", name: "Series", blurb: "Each series as one entry, ranked against the others.", question: "Which series did you like more?", config: defaultConfig({ rule: all({ field: "seriesShape", op: "inSeries" }), grouping: { series: "group", seriesOverrides: {}, seriesChoice: {}, custom: [] } }) },
  { id: "genre", name: "By genre", blurb: "Pick a genre and rank inside it.", question: DEFAULT_QUESTION, config: defaultConfig({ rule: all({ field: "genre", op: "any", values: [] }) }) },
  { id: "blank", name: "Custom", blurb: "Start from the whole library and add rules.", question: DEFAULT_QUESTION, config: defaultConfig({ rule: all() }) },
];

export const templateById = (id: string | null | undefined) => TEMPLATES.find((t) => t.id === id) ?? null;

const statusRule = (status: WatchStatus): RuleGroup => ({ kind: "group", mode: "all", children: [{ field: "watchStatus", op: "any", values: [status] }] });

const field = (...children: RuleGroup["children"]): RuleGroup => ({ kind: "group", mode: "all", children });

/** More presets for units without watch statuses: what has been played, by how much and when. */
const PLAYED: Partial<Record<Unit, () => { id: string; name: string; blurb: string; rule: RuleGroup }>> = {
  album: () => ({ id: "played-10", name: "Albums I've played 10+ times", blurb: "Albums with at least ten recorded plays.", rule: field({ field: "playCount", op: "range", min: 10, max: null }) }),
  track: () => ({ id: "one-artist", name: "Tracks by one artist", blurb: "Pick an artist and rank their tracks.", rule: field({ field: "showId", op: "in", values: [] }) }),
  artist: () => ({ id: "this-year", name: "Top artists this year", blurb: "Artists you've played since January 1.", rule: field({ field: "lastWatched", op: "range", from: `${new Date().getFullYear()}-01-01`, to: null }) }),
};

/**
 * Removable presets for one unit. Everything defaults to every imported title (watched or not);
 * Watched, Watchlist, In progress and Rated each add one watch-status condition, where the unit has it.
 * Imported items have no presets: an import creates its pile directly.
 */
export function templatesFor(unit: Unit): Template[] {
  if (unit === "book") return TEMPLATES;
  if (isFileUnit(unit)) return [];
  const copy = mediaCopy(unit);
  const has = new Set(watchStatusesFor(unit));
  const make = (id: string, name: string, blurb: string, rule: RuleGroup): Template => ({ id, name, blurb, question: copy.question, config: defaultConfig({ unit, rule }) });
  const out: Template[] = [make("all", "All", `Every ${copy.singular} in your library${has.size ? ", watched or not" : ""}.`, { kind: "group", mode: "all", children: [] })];
  if (has.has("watched")) out.push(make("watched", "Watched", `${cap(copy.plural)} with at least one recorded play.`, statusRule("watched")));
  if (has.has("watchlist")) out.push(make("watchlist", "Watchlist", `${cap(copy.plural)} on your watchlist.`, statusRule("watchlist")));
  if (has.has("inProgress")) out.push(make("in-progress", "In progress", `Started ${copy.plural} with aired episodes still unwatched.`, statusRule("inProgress")));
  if (has.has("rated")) out.push(make("rated", "Rated", `${cap(copy.plural)} you have rated.`, statusRule("rated")));
  const played = PLAYED[unit]?.();
  if (played) out.push(make(played.id, played.name, played.blurb, played.rule));
  return out;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const templateFor = (unit: Unit, id: string | null | undefined): Template | null => templatesFor(unit).find((t) => t.id === id) ?? null;
