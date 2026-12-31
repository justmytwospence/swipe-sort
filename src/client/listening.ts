// Listening history from an imported sheet. Dates and progress are private: they stay in `facets`,
// and warnings carry counts alone. A missing or unrecognized status is unknown, not unplayed.

import type { Sheet } from "@/client/import";
import { durationSeconds, feedDate, safeText, type FeedEntry } from "@/domain/feed";

export type ListeningStatus = "played" | "partial" | "unplayed" | "unknown";
export type ListeningColumns = Record<"show" | "episode" | "date" | "status" | "position" | "duration", number | null>;
export type ListeningRow = FeedEntry<{ date: string | null; status: ListeningStatus; position: number | null; duration: number | null }>;
export type Listening = { rows: ListeningRow[]; duplicates: number; skipped: number; warnings: string[] };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Header names whose yes/true cells mean the episode was played. */
const FLAGS = ["played", "completed", "finished", "listened"];
// No publication dates: they say nothing about listening.
const HEADERS: Record<keyof ListeningColumns, string[]> = {
  show: ["show", "showname", "showtitle", "podcast", "podcastname", "podcasttitle", "series"],
  episode: ["episode", "episodetitle", "episodename", "title", "name"],
  date: ["date", "listenedat", "listeneddate", "datelistened", "playedat", "playeddate", "lastplayed", "lastlistened", "completedat", "datecompleted"],
  status: ["status", "playstatus", "playedstatus", "playingstatus", ...FLAGS],
  position: ["position", "positionseconds", "playbackposition", "playedupto", "progressseconds"],
  duration: ["duration", "durationseconds", "episodeduration", "length"],
};

/** Columns by header name. */
export function detectListeningColumns(headers: string[]): ListeningColumns {
  const labels = headers.map(norm);
  const pick = (names: string[]) => {
    const n = names.find((x) => labels.includes(x));
    return n == null ? null : labels.indexOf(n);
  };
  return Object.fromEntries(Object.entries(HEADERS).map(([field, names]) => [field, pick(names)])) as ListeningColumns;
}

const STATUS = new Map<string, ListeningStatus>([
  ...["played", "completed", "complete", "finished", "listened", "done"].map((s) => [s, "played"] as const),
  ...["partial", "partiallyplayed", "partlyplayed", "inprogress", "started", "playing"].map((s) => [s, "partial"] as const),
  ...["unplayed", "notplayed", "unlistened", "notstarted"].map((s) => [s, "unplayed"] as const),
  ["unknown", "unknown"],
]);
/** How much a status says, when rows for one episode are merged. */
const WEIGHT: Record<ListeningStatus, number> = { unknown: 0, unplayed: 1, partial: 2, played: 3 };

/** Adds what another row says about an episode: the most you heard of it, the last time you did. */
export function addListening(f: ListeningRow["facets"], next: ListeningRow["facets"]): void {
  if (WEIGHT[next.status] > WEIGHT[f.status]) f.status = next.status;
  if (next.date && (!f.date || next.date > f.date)) f.date = next.date;
  if (next.position != null) f.position = Math.max(next.position, f.position ?? 0);
  f.duration ??= next.duration;
}

/** One row per show and episode, in first-seen order. `name` is the episode and `subtitle` the show. */
export function listeningFromSheet(sheet: Sheet, header: boolean, mapping: ListeningColumns): Listening {
  const data = header ? sheet.rows.slice(1) : sheet.rows;
  const flag = header && mapping.status != null && FLAGS.includes(norm(sheet.rows[0]?.[mapping.status] ?? ""));
  const at = (r: string[], i: number | null) => (i == null ? "" : (r[i] ?? "").trim());
  const key = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
  const rows = new Map<string, ListeningRow>();
  const conflicting = new Set<string>();
  let duplicates = 0;
  let skipped = 0;
  let unrecognized = 0;
  let undated = 0;

  for (const r of data) {
    const episode = at(r, mapping.episode);
    const name = safeText(episode);
    if (!name) {
      skipped++;
      continue;
    }
    const show = at(r, mapping.show);
    const rawDate = at(r, mapping.date);
    const date = feedDate(rawDate);
    if (rawDate && !date) undated++;
    const position = durationSeconds(at(r, mapping.position));
    const duration = durationSeconds(at(r, mapping.duration)) || null;
    const said = norm(at(r, mapping.status));
    // "no" in a played column can't tell unplayed from partly played.
    const no = flag && (said === "no" || said === "false");
    let status: ListeningStatus = "unknown";
    if (flag && (said === "yes" || said === "true")) status = "played";
    else if (said) {
      const known = STATUS.get(said);
      if (known) status = known;
      else if (!no) unrecognized++;
    }
    // Progress counts only where the file gives no status; position 0 proves nothing.
    if ((!at(r, mapping.status) || no) && position) status = !no && duration && position >= duration ? "played" : "partial";

    const identity = JSON.stringify([key(show), key(episode)]);
    const seen = rows.get(identity);
    if (!seen) {
      rows.set(identity, { identity, name, subtitle: safeText(show), facets: { date, status, position, duration } });
      continue;
    }
    duplicates++;
    const f = seen.facets;
    if (status !== f.status && (status === "unplayed" || f.status === "unplayed") && status !== "unknown" && f.status !== "unknown") conflicting.add(identity);
    addListening(f, { date, status, position, duration });
  }

  const list = [...rows.values()];
  const showless = list.filter((x) => x.subtitle == null).length;
  const warnings: string[] = [];
  if (skipped) warnings.push(`Skipped rows without a usable episode title: ${skipped}`);
  if (duplicates) warnings.push(`Repeated rows for an episode merged: ${duplicates}`);
  if (conflicting.size) warnings.push(`Episodes marked both unplayed and listened to, counted as listened to: ${conflicting.size}`);
  if (showless) warnings.push(`Episodes without a show name: ${showless}`);
  if (unrecognized) warnings.push(`Unrecognized statuses, left unknown: ${unrecognized}`);
  if (undated) warnings.push(`Dates that couldn't be read: ${undated}`);
  return { rows: list, duplicates, skipped, warnings };
}
