import { describe, expect, it } from "vitest";
import { ROSTERS } from "@/domain/rosters";
import { NBA_2025_26 } from "@/domain/rosters/nba-2025-26";

describe("NBA 2025-26", () => {
  it("has 30 unique franchises in six divisions of five", () => {
    for (const key of ["id", "name", "abbreviation"] as const) expect(new Set(NBA_2025_26.map((t) => t[key])).size).toBe(30);
    const divisions = new Map<string, string[]>();
    for (const t of NBA_2025_26) divisions.set(t.division, [...(divisions.get(t.division) ?? []), t.conference]);
    expect(divisions.size).toBe(6);
    for (const conferences of divisions.values()) {
      expect(conferences).toHaveLength(5);
      expect(new Set(conferences).size).toBe(1);
    }
  });

  it("is exported as a roster, with the two Los Angeles teams distinct", () => {
    const [nba] = ROSTERS;
    expect(nba).toMatchObject({ id: "nba-2025-26", league: "NBA", season: "2025-26" });
    expect(new Set(nba.teams.map((t) => t.identity)).size).toBe(30);
    const la = nba.teams.filter((t) => t.subtitle === "Los Angeles · Pacific");
    expect(la.map((t) => t.name)).toEqual(["Clippers", "Lakers"]);
    expect(la[0].identity).not.toBe(la[1].identity);
  });
});
