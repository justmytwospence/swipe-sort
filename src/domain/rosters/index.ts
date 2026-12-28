import { parseTeams, type TeamEntry } from "@/domain/teams";
import { NBA_2025_26 } from "./nba-2025-26";

export type LeagueRoster = { id: string; league: string; season: string; teams: TeamEntry[] };

const league = (id: string, league: string, season: string, teams: readonly { id: string; city: string; name: string; division: string }[]): LeagueRoster => ({
  id,
  league,
  season,
  teams: parseTeams(teams.map((t, i) => ({ line: i + 1, id: t.id, name: t.name, city: t.city, league, season, division: t.division }))).rosters[0].teams,
});

export const ROSTERS: readonly LeagueRoster[] = [league("nba-2025-26", "NBA", "2025-26", NBA_2025_26)];
