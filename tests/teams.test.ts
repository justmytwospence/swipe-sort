import { describe, expect, it } from "vitest";
import { toSheet } from "@/client/import";
import { detectTeamColumns, teamRowsFromSheet } from "@/client/team-import";
import { parseTeams, TEAM_QUESTIONS } from "@/domain/teams";

const parse = (table: string[][]) => {
  const sheet = toSheet(table);
  return parseTeams(teamRowsFromSheet(sheet, true, detectTeamColumns(sheet.rows[0])));
};

describe("team columns", () => {
  it("detects headers, taking a team id only when it says so", () => {
    expect(detectTeamColumns(["Team_ID", "Team", "City", "League", "Season", "Division"])).toEqual({ id: 0, name: 1, city: 2, league: 3, season: 4, division: 5 });
    expect(detectTeamColumns([" team  id "]).id).toBe(0);
    expect(detectTeamColumns(["ID", "teamid", "Name"])).toEqual({ id: null, name: 2, city: null, league: null, season: null, division: null });
  });

  it("builds trimmed rows with file positions, with or without a header", () => {
    const sheet = toSheet([["Name", "City"], [], [" Owls ", "Ames"], ["Elks"]]);
    const columns = detectTeamColumns(sheet.rows[0]);
    expect(teamRowsFromSheet(sheet, true, columns).map((r) => [r.line, r.name, r.city])).toEqual([
      [3, "Owls", "Ames"],
      [4, "Elks", ""],
    ]);
    expect(teamRowsFromSheet(sheet, false, columns)[0]).toMatchObject({ line: 1, name: "Name" });
  });
});

describe("parseTeams", () => {
  it("returns publishable text and facets", () => {
    expect(parse([["team_id", "name", "city", "league", "season", "division"], ["7", "Owls", "Ames", "Rec", "2025", "North"], ["8", "Elks", "", "", "2025", ""]]).rosters).toEqual([
      {
        season: "2025",
        teams: [
          { identity: "id:7", name: "Owls", subtitle: "Ames · North", facets: { league: "Rec", season: "2025", division: "North" } },
          { identity: "id:8", name: "Elks", subtitle: null, facets: { league: null, season: "2025", division: null } },
        ],
      },
    ]);
  });

  it("keeps seasons independent and a renamed team's identity by id", () => {
    const out = parse([["team id", "name", "city", "season"], ["1", "Sonics", "Seattle", "2008"], ["1", "Thunder", "Oklahoma City", "2009"], ["2", "Owls", "Ames", "2009"]]);
    expect(out.errors).toEqual([]);
    expect(out.rosters.map((r) => [r.season, r.teams.map((t) => t.name)])).toEqual([
      ["2008", ["Sonics"]],
      ["2009", ["Thunder", "Owls"]],
    ]);
    expect(out.rosters[1].teams[0].identity).toBe(out.rosters[0].teams[0].identity);
  });

  it("rejects blank and duplicate ids by row, without quoting them", () => {
    const out = parse([["team id", "name", "season"], ["secret-1", "Owls", "1"], ["", "Elks", "1"], ["secret-1", "Rams", "1"], ["secret-1", "Owls", "2"]]);
    expect(out.rosters).toEqual([]);
    expect(out.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(out.errors[1].message).toContain("row 2");
    expect(JSON.stringify(out.errors)).not.toContain("secret");
  });

  it("matches on normalized city and name without ids, keeping one city's teams apart", () => {
    const out = parse([["name", "city", "division"], ["Cubs", "Chicago", "A"], ["White Sox", "Chicago", "A"], [" CUBS", "chicago.", "B"], ["", "Ames", ""]]);
    expect(out.rosters[0].teams.map((t) => t.identity)).toEqual(["team:chicago|cubs", "team:chicago|white sox"]);
    expect(out.counts).toEqual({ rows: 4, teams: 2, merged: 1, skipped: 1, ambiguous: 1 });
    expect(out.warnings.map((w) => w.line)).toEqual([5, 4]);
  });

  it("flags two ids sharing a city and name, and undated rows beside seasons", () => {
    const out = parse([["team id", "name", "season"], ["1", "Owls", ""], ["2", "Owls", ""], ["3", "Elks", "2025"]]);
    expect(out.rosters.map((r) => r.season)).toEqual(["2025", null]);
    expect(out.counts).toMatchObject({ teams: 3, ambiguous: 1 });
    expect(out.warnings.map((w) => w.line)).toEqual([3, 2, 3]);
  });

  it("bounds name and subtitle at 200 characters", () => {
    const out = parse([["name", "city"], ["x".repeat(201), ""], ["Owls", "y".repeat(300)]]);
    expect(out.counts.skipped).toBe(1);
    expect(out.rosters[0].teams[0].subtitle).toHaveLength(200);
  });

  it("keeps the fandom and strength questions apart", () => {
    expect(TEAM_QUESTIONS.map((q) => [q.id, q.question])).toEqual([
      ["fandom", "Who would I root for?"],
      ["strength", "Who is strongest right now?"],
    ]);
  });
});
