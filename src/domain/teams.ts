// Team rosters for ranking: from a mapped file or a built-in league, one independent roster per season.

import type { RowProblem } from "@/client/import";
import { IMPORT_MAX_TEXT } from "@/domain/import";

/** Kept apart so that who you like never mixes with who is winning: each is its own pile. */
export const TEAM_QUESTIONS = [
  { id: "fandom", question: "Who would I root for?" },
  { id: "strength", question: "Who is strongest right now?" },
] as const;

/** One mapped row, cells trimmed; `line` is its position in the file and blank cells are "". */
export type TeamRow = { line: number; id: string; name: string; city: string; league: string; season: string; division: string };

export type TeamEntry = {
  /** Matches the same team on re-import and across seasons. Local only. */
  identity: string;
  name: string;
  subtitle: string | null;
  facets: { league: string | null; season: string | null; division: string | null };
};

export type TeamRoster = { season: string | null; teams: TeamEntry[] };

export type ParsedTeams = {
  /** By season, undated last; teams in file order. Empty when there are errors. */
  rosters: TeamRoster[];
  errors: RowProblem[];
  warnings: RowProblem[];
  counts: { rows: number; teams: number; merged: number; skipped: number; ambiguous: number };
};

// Letters and digits of any script, without accents, so punctuation and spacing don't split a team.
const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim() || s.toLowerCase();

const cut = (s: string) => s.slice(0, IMPORT_MAX_TEXT).trim() || null;

export function parseTeams(rows: TeamRow[]): ParsedTeams {
  const errors: RowProblem[] = [];
  const warnings: RowProblem[] = [];
  const counts = { rows: rows.length, teams: 0, merged: 0, skipped: 0, ambiguous: 0 };
  const kept = rows.filter((r) => {
    const problem = !r.name ? "Skipped: the team name is missing." : r.name.length > IMPORT_MAX_TEXT ? `Skipped: the team name is longer than ${IMPORT_MAX_TEXT} characters.` : null;
    if (problem) {
      warnings.push({ line: r.line, message: problem });
      counts.skipped++;
    }
    return !problem;
  });
  const byId = kept.some((r) => r.id);
  const seasons = new Map<string, Map<string, { row: TeamRow; team: TeamEntry }>>();
  const names = new Map<string, number>();

  for (const row of kept) {
    if (byId && !row.id) {
      errors.push({ line: row.line, message: "Team ID is blank. Give every team an ID, or remove the column." });
      continue;
    }
    const place = `${fold(row.city)}|${fold(row.name)}`;
    const identity = byId ? `id:${row.id}` : `team:${place}`;
    const season = seasons.get(row.season) ?? new Map<string, { row: TeamRow; team: TeamEntry }>();
    seasons.set(row.season, season);
    const first = season.get(identity);
    if (first) {
      if (byId) {
        errors.push({ line: row.line, message: `Team ID repeats row ${first.row.line} in the same season.` });
      } else {
        const differs = fold(row.league) !== fold(first.row.league) || fold(row.division) !== fold(first.row.division);
        counts.merged++;
        if (differs) counts.ambiguous++;
        warnings.push({ line: row.line, message: `Merged with row ${first.row.line}: same city and name${differs ? ", but the league or division differs; kept the first" : ""}.` });
      }
      continue;
    }
    if (byId) {
      const key = JSON.stringify([row.season, place]);
      const other = names.get(key);
      if (other != null) {
        counts.ambiguous++;
        warnings.push({ line: row.line, message: `Same city and name as row ${other} with a different Team ID; kept both.` });
      } else names.set(key, row.line);
    }
    const subtitle = cut([row.city, row.division].filter(Boolean).join(" · "));
    season.set(identity, {
      row,
      team: { identity, name: row.name, subtitle, facets: { league: cut(row.league), season: cut(row.season), division: cut(row.division) } },
    });
  }

  if (errors.length) return { rosters: [], errors, warnings, counts };
  if (seasons.size > 1) {
    for (const { row } of seasons.get("")?.values() ?? []) warnings.push({ line: row.line, message: "No season: listed in a separate undated roster." });
  }
  const rosters = [...seasons]
    .sort(([a], [b]) => Number(!a) - Number(!b) || (a < b ? -1 : a > b ? 1 : 0))
    .map(([season, teams]) => ({ season: cut(season), teams: [...teams.values()].map((t) => t.team) }));
  counts.teams = rosters.reduce((n, r) => n + r.teams.length, 0);
  return { rosters, errors, warnings, counts };
}
