// NBA teams, 2025-26. Verified 2026-12-28 against English Wikipedia: "National Basketball Association"
// (teams table: conferences and divisions) and its "National Basketball Association team abbreviations"
// WikiProject list. `city` is the place as the team's name gives it (Golden State, not San Francisco).
// Ids are ours and permanent: a franchise keeps its number through a move or a rename.

export type NbaTeam = { id: string; city: string; name: string; abbreviation: string; conference: "Eastern" | "Western"; division: string };

const team = (n: number, city: string, name: string, abbreviation: string, conference: NbaTeam["conference"], division: string): NbaTeam => ({
  id: `nba-${String(n).padStart(2, "0")}`,
  city,
  name,
  abbreviation,
  conference,
  division,
});

export const NBA_2025_26: readonly NbaTeam[] = [
  team(1, "Boston", "Celtics", "BOS", "Eastern", "Atlantic"),
  team(2, "Brooklyn", "Nets", "BKN", "Eastern", "Atlantic"),
  team(3, "New York", "Knicks", "NYK", "Eastern", "Atlantic"),
  team(4, "Philadelphia", "76ers", "PHI", "Eastern", "Atlantic"),
  team(5, "Toronto", "Raptors", "TOR", "Eastern", "Atlantic"),
  team(6, "Chicago", "Bulls", "CHI", "Eastern", "Central"),
  team(7, "Cleveland", "Cavaliers", "CLE", "Eastern", "Central"),
  team(8, "Detroit", "Pistons", "DET", "Eastern", "Central"),
  team(9, "Indiana", "Pacers", "IND", "Eastern", "Central"),
  team(10, "Milwaukee", "Bucks", "MIL", "Eastern", "Central"),
  team(11, "Atlanta", "Hawks", "ATL", "Eastern", "Southeast"),
  team(12, "Charlotte", "Hornets", "CHA", "Eastern", "Southeast"),
  team(13, "Miami", "Heat", "MIA", "Eastern", "Southeast"),
  team(14, "Orlando", "Magic", "ORL", "Eastern", "Southeast"),
  team(15, "Washington", "Wizards", "WAS", "Eastern", "Southeast"),
  team(16, "Denver", "Nuggets", "DEN", "Western", "Northwest"),
  team(17, "Minnesota", "Timberwolves", "MIN", "Western", "Northwest"),
  team(18, "Oklahoma City", "Thunder", "OKC", "Western", "Northwest"),
  team(19, "Portland", "Trail Blazers", "POR", "Western", "Northwest"),
  team(20, "Utah", "Jazz", "UTA", "Western", "Northwest"),
  team(21, "Golden State", "Warriors", "GSW", "Western", "Pacific"),
  team(22, "Los Angeles", "Clippers", "LAC", "Western", "Pacific"),
  team(23, "Los Angeles", "Lakers", "LAL", "Western", "Pacific"),
  team(24, "Phoenix", "Suns", "PHX", "Western", "Pacific"),
  team(25, "Sacramento", "Kings", "SAC", "Western", "Pacific"),
  team(26, "Dallas", "Mavericks", "DAL", "Western", "Southwest"),
  team(27, "Houston", "Rockets", "HOU", "Western", "Southwest"),
  team(28, "Memphis", "Grizzlies", "MEM", "Western", "Southwest"),
  team(29, "New Orleans", "Pelicans", "NOP", "Western", "Southwest"),
  team(30, "San Antonio", "Spurs", "SAS", "Western", "Southwest"),
];
