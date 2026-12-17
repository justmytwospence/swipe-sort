import { describe, expect, it } from "vitest";
import { defaultConfig, UNITS, type RuleGroup, type Unit } from "@/domain/types";
import { boundedName, suggestPileName } from "@/ui/pileName";

const lookup = { series: new Map<number, string>(), lists: new Map<number, string>(), shows: new Map<number, string>() };
const rule = (...children: RuleGroup["children"]): RuleGroup => ({ kind: "group", mode: "all", children });
const suggest = (unit: Unit, r: RuleGroup, grouping = defaultConfig().grouping) => suggestPileName(unit, r, grouping, lookup);

describe("pile name suggestions", () => {
  it("names each unit", () => {
    expect(UNITS.map((u) => suggest(u, rule()))).toEqual(["Books", "Movies", "TV Shows", "TV Seasons", "TV Episodes", "Items"]);
  });
  it("uses classification, forms and genres", () => {
    expect(suggest("book", rule({ field: "classification", op: "in", values: ["fiction"] }))).toBe("Fiction Books");
    expect(suggest("book", rule({ field: "form", op: "in", values: ["short_story", "collection"] }))).toBe("Short Stories");
    expect(suggest("book", rule({ field: "genre", op: "any", values: ["science fiction"] }))).toBe("Science Fiction Books");
  });
  it("describes compatible filters without implying ambiguous matches", () => {
    const genre = { field: "genre", op: "any", values: ["sci-fi", "comedy"] } as const;
    expect(suggest("movie", rule({ ...genre, values: [...genre.values] }, { field: "watchStatus", op: "any", values: ["watched"] }))).toBe("Watched Sci-Fi & Comedy Movies");
    expect(suggest("book", rule({ field: "status", op: "in", values: [3] }))).toBe("Books");
    expect(suggest("book", rule({ field: "status", op: "in", values: [1] }))).toBe("Books to Read");
    expect(suggest("movie", rule({ field: "releaseYear", op: "range", min: 2024, max: 2024 }))).toBe("2024 Movies");
    expect(suggest("book", rule({ field: "author", op: "any", values: ["Ursula K. Le Guin"] }))).toBe("Books by Ursula K. Le Guin");
    expect(suggest("book", rule(), { ...defaultConfig().grouping, series: "group" })).toBe("Book Series");
    expect(suggest("movie", rule({ kind: "group", mode: "any", children: [{ ...genre, values: ["drama"] }, { ...genre, values: ["comedy"] }] }, { kind: "group", mode: "not", children: [{ ...genre, values: ["horror"] }] }))).toBe("Movies");
    expect(suggest("movie", rule({ ...genre, values: ["drama"] }, { ...genre, values: ["comedy"] }))).toBe("Movies");
  });
  it("resolves selected names without guessing unknown IDs", () => {
    const names = { ...lookup, shows: new Map([[1, "Severance"]]), lists: new Map([[1, "Beach Books"]]) };
    expect(suggestPileName("season", rule({ field: "showId", op: "in", values: [1] }), defaultConfig().grouping, names)).toBe("Severance Seasons");
    expect(suggestPileName("book", rule({ field: "list", op: "in", values: [1] }), defaultConfig().grouping, names)).toBe("Beach Books");
    expect(suggestPileName("book", rule({ field: "series", op: "in", values: [1] }), defaultConfig().grouping, names)).toBe("Books");
  });
  it("bounds Unicode names without splitting surrogate pairs", () => {
    expect(boundedName(`${"a".repeat(79)}😀`, "Books")).toBe("a".repeat(79));
    expect(boundedName("   ", "Books")).toBe("Books");
    expect(suggest("book", rule({ field: "genre", op: "any", values: [`${"x".repeat(78)}😀`] }))).toBe("Books");
  });
});
