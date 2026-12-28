import { parseTeams, TEAM_QUESTIONS, type TeamRow } from "@/domain/teams";
import { ROSTERS, type LeagueRoster } from "@/domain/rosters";
import type { ImportAdapter, PreviewRow } from "../importAdapters";
import { detectTeamColumns, teamRowsFromSheet, type TeamColumns } from "../team-import";

/** "2025-26", "2025–2026" or "2025": over once its last year's summer is. */
export function seasonOver(season: string | null, now = new Date()): boolean {
  const m = /^(\d{4})(?:\s*[-–/]\s*(\d{2}|\d{4}))?$/.exec(season?.trim() ?? "");
  if (!m) return false;
  const end = !m[2] ? Number(m[1]) : m[2].length === 4 ? Number(m[2]) : Math.floor(Number(m[1]) / 100) * 100 + Number(m[2]) + (Number(m[2]) < Number(m[1]) % 100 ? 100 : 0);
  // A season named for two years ends in the summer of the second; one of a single year ends with it.
  return now.getFullYear() > end || (!!m[2] && now.getFullYear() === end && now.getMonth() >= 7);
}

const UNDATED = "undated";

export const teamsAdapter: ImportAdapter = {
  id: "teams",
  label: "Sports teams",
  hint: "A league roster: a team per row, with its city, league, season and division if you have them. A Team ID column keeps your choices when a team moves or changes its name. Each season is its own pile.",
  accept: ".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  multiple: false,
  fields: [
    { key: "name", label: "Team", required: true },
    { key: "city", label: "City" },
    { key: "division", label: "Division" },
    { key: "season", label: "Season" },
    { key: "league", label: "League" },
    { key: "id", label: "Team ID" },
  ],
  detect: (headers) => detectTeamColumns(headers),
  builtins: ROSTERS.map((r) => ({ id: r.id, label: `${r.league} ${r.season}`, data: r })),
  parse(docs, selection) {
    const ready = docs.map((d) => d.data as LeagueRoster | undefined).filter((r) => r != null);
    const rows: TeamRow[] = docs.flatMap((d) => (d.sheet ? teamRowsFromSheet(d.sheet, d.header, d.mapping as TeamColumns) : []));
    const parsed = parseTeams(rows);
    const rosters = [...ready.map((r) => ({ season: r.season as string | null, teams: r.teams })), ...parsed.rosters];
    const value = (r: { season: string | null }) => r.season ?? UNDATED;
    // The latest season, unless you chose another; undated ones come last.
    const dated = rosters.filter((r) => r.season);
    const chosen = rosters.find((r) => value(r) === selection.choices.season) ?? dated.at(-1) ?? rosters[0];
    const teams: PreviewRow[] = (chosen?.teams ?? []).map((t) => ({ identity: t.identity, name: t.name, subtitle: t.subtitle, facets: t.facets }));
    const leagues = [...new Set(teams.map((t) => t.facets.league as string | null).filter((l) => l != null))];
    return {
      rows: teams,
      choices: rosters.length > 1 ? [{ key: "season", label: "Season", options: rosters.map((r) => ({ value: value(r), label: `${r.season ?? "No season"} (${r.teams.length})` })), value: value(chosen!) }] : [],
      filters: [
        { facet: "league", label: "League", kind: "choice" },
        { facet: "division", label: "Division", kind: "choice" },
      ],
      suggestions: [],
      summary: `${teams.length} ${teams.length === 1 ? "team" : "teams"}`,
      notes: parsed.warnings.map((w) => `Row ${w.line}: ${w.message}`),
      errors: parsed.errors.map((e) => `Row ${e.line}: ${e.message}`),
      questions: TEAM_QUESTIONS.map((q) => q.question),
      ...(chosen?.season || leagues.length === 1 ? { name: [leagues.length === 1 ? leagues[0] : null, chosen?.season].filter(Boolean).join(" ") } : {}),
      historical: seasonOver(chosen?.season ?? null),
    };
  },
};
