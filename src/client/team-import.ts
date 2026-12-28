// Team columns of an imported sheet: header detection and the typed rows `parseTeams` takes.

import type { Sheet } from "@/client/import";
import type { TeamRow } from "@/domain/teams";

export type TeamColumns = { id: number | null; name: number | null; city: number | null; league: number | null; season: number | null; division: number | null };

const HEADERS: Record<keyof TeamColumns, string[]> = {
  // Never a bare "id": it is as likely to number rows as to name a team.
  id: ["team id"],
  name: ["name", "team", "team name"],
  city: ["city", "team city", "location"],
  league: ["league"],
  season: ["season"],
  division: ["division"],
};

export function detectTeamColumns(headers: string[]): TeamColumns {
  const labels = headers.map((h) => h.toLowerCase().replace(/[\s_]+/g, " ").trim());
  const pick = (field: keyof TeamColumns) => {
    for (const name of HEADERS[field]) {
      const i = labels.indexOf(name);
      if (i >= 0) return i;
    }
    return null;
  };
  return { id: pick("id"), name: pick("name"), city: pick("city"), league: pick("league"), season: pick("season"), division: pick("division") };
}

export function teamRowsFromSheet(sheet: Sheet, header: boolean, columns: TeamColumns): TeamRow[] {
  const from = header ? 1 : 0;
  return sheet.rows.slice(from).map((r, k) => {
    const at = (i: number | null) => (i == null ? "" : (r[i] ?? "").trim());
    return {
      line: sheet.lines[k + from],
      id: at(columns.id),
      name: at(columns.name),
      city: at(columns.city),
      league: at(columns.league),
      season: at(columns.season),
      division: at(columns.division),
    };
  });
}
