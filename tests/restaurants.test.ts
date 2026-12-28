import { describe, expect, it } from "vitest";
import { IMPORT_MAX_TEXT } from "@/domain/import";
import { applyVenueMerges, mergeVenues, type VenueMerge, type VenueRow } from "@/domain/restaurants";

const venue = (name: string, over: Partial<VenueRow> = {}): VenueRow => ({ name, ...over });
const cards = (m: VenueMerge) => m.entries.map((e) => [e.name, e.subtitle]);
const identities = (m: VenueMerge) => m.entries.map((e) => e.identity);

const saved = [
  venue("Noodle Bar", { address: "12 Test Street", city: "Springfield", neighborhood: "Old Town", cuisine: "Ramen", list: "Want to try" }),
  venue("Taco Stand", { address: "4 Sample Ave", city: "Springfield", cuisine: "Mexican", list: "Want to try", visited: "no" }),
  venue("Harbor Grill", { address: "9 Pier Road", city: "Shelbyville", list: "Want to try" }),
];
const history = [
  venue("noodle bar", { address: "12 Test St.", list: "Dining history", visitDate: "2031-02-03", rating: "4" }),
  venue("Noodle Bar", { address: "12 Test St", list: "Dining history", visitDate: "2031-04-05" }),
  venue("Harbor Grill", { address: "9 Pier Road", city: "Shelbyville", list: "Dining history", visited: "yes" }),
  venue("Curry House", { address: "77 Fixture Blvd", city: "Springfield", list: "Dining history", visitDate: "2031-06-07" }),
];

describe("merging venue lists", () => {
  it("merges overlapping lists, collapsing repeat visits, without assuming saved means visited", () => {
    const m = mergeVenues([...saved, ...history]);
    expect(m.entries.map((e) => [e.name, e.facets.visited, e.facets.lists])).toEqual([
      ["Curry House", "yes", ["Dining history"]],
      ["Harbor Grill", "yes", ["Dining history", "Want to try"]],
      ["Noodle Bar", "yes", ["Dining history", "Want to try"]],
      ["Taco Stand", "no", ["Want to try"]],
    ]);
    expect(m.counts).toEqual({ rows: 7, entries: 4, merged: 3, skipped: 0, ambiguous: 0 });
    expect(mergeVenues([saved[0]]).entries[0].facets.visited).toBe("unknown");
    expect(mergeVenues([venue("A", { visited: "no", visitDate: "2031-01-01" })]).entries[0].facets.visited).toBe("yes");
  });

  it("filters to the visited places of one city", () => {
    const m = mergeVenues([...saved, ...history]);
    expect(m.entries.filter((e) => e.facets.city === "Springfield" && e.facets.visited === "yes").map((e) => e.name)).toEqual(["Curry House", "Noodle Bar"]);
  });

  it("gives the same output and identities whatever order the lists arrive in", () => {
    const m = mergeVenues([...saved, ...history]);
    const again = mergeVenues([...history, ...saved].reverse());
    expect(again.entries).toEqual(m.entries);
    // A re-import with another list keeps what was already there.
    const more = mergeVenues([...saved, ...history, venue("Bakery", { address: "1 Crumb Lane" })]);
    expect(identities(more)).toEqual(expect.arrayContaining(identities(m)));
  });

  it("keeps chain branches distinct and tells them apart", () => {
    const m = mergeVenues([
      venue("Burger Co", { address: "1 First St", city: "Springfield", cuisine: "Burgers" }),
      venue("Burger Co", { address: "200 Ninth Ave", city: "Shelbyville", cuisine: "Burgers" }),
      venue("Soup Co", { address: "5 Elm St", city: "Springfield", neighborhood: "North" }),
      venue("Soup Co", { address: "80 Oak Ave", city: "Springfield", neighborhood: "South" }),
    ]);
    expect(cards(m)).toEqual([
      ["Burger Co", "Burgers · Shelbyville"],
      ["Burger Co", "Burgers · Springfield"],
      ["Soup Co", "North"],
      ["Soup Co", "South"],
    ]);
    expect(m.ambiguous).toEqual([]);
    expect(m.needsLabel).toEqual([]);
  });

  it("flags cards that would still look identical", () => {
    const m = mergeVenues([
      venue("Pizza Co", { address: "1 First St", city: "Springfield" }),
      venue("Pizza Co", { address: "300 Third Ave", city: "Springfield" }),
    ]);
    expect(cards(m)).toEqual([["Pizza Co", "Springfield"], ["Pizza Co", "Springfield"]]);
    expect(m.needsLabel).toEqual([identities(m)]);
  });

  it("keeps a missing or merely similar address apart and reports it", () => {
    const m = mergeVenues([
      venue("Dumpling Den", { address: "8 Lantern St", list: "A" }),
      venue("Dumpling Den", { list: "B" }),
      venue("Waffle Spot", { address: "30 Maple Ave", list: "A" }),
      venue("Waffle Spot", { address: "30 Maple Ave, Suite 2", list: "B" }),
    ]);
    expect(m.counts).toMatchObject({ entries: 4, merged: 0, ambiguous: 2 });
    expect(m.ambiguous.map((a) => a.reason).sort()).toEqual(["missing-address", "similar-address"]);
    expect(new Set(identities(m)).size).toBe(4);
  });

  it("collapses dated visits without an address within one list only", () => {
    const m = mergeVenues([
      venue("Cafe", { list: "History", visitDate: "2031-01-01" }),
      venue("Cafe", { list: "History", visitDate: "2031-02-02" }),
      venue("Cafe", { list: "Saved" }),
    ]);
    expect(m.counts).toMatchObject({ entries: 2, merged: 1, ambiguous: 1 });
    expect(m.entries.every((e) => e.subtitle === null)).toBe(true);
  });

  it("merges on a place ID first and never merges conflicting IDs", () => {
    const m = mergeVenues([
      venue("Sushi Ko", { place: "synthetic-place-0001", address: "2 Reef Rd" }),
      venue("Sushi Ko Downtown", { place: "https://maps.example.com/?place_id=synthetic-place-0001" }),
      venue("Pho Corner", { place: "synthetic-place-0002", address: "3 Basil Dr" }),
      venue("Pho Corner", { place: "synthetic-place-0003", address: "3 Basil Dr" }),
      venue("Pho Corner", { address: "3 Basil Drive" }),
    ]);
    expect(m.entries.map((e) => e.name)).toEqual(["Pho Corner", "Pho Corner", "Pho Corner", "Sushi Ko"]);
    expect(m.ambiguous.map((a) => a.reason)).toEqual(["same-address", "same-address"]);
    expect(m.warnings).toEqual(["Same name and address but different place IDs, kept separate: 1."]);
  });

  it("does not merge one address in two cities", () => {
    const m = mergeVenues([venue("Deli", { address: "10 Main St", city: "Springfield" }), venue("Deli", { address: "10 Main St", city: "Shelbyville" })]);
    expect(m.counts).toMatchObject({ entries: 2, ambiguous: 0 });
    expect(new Set(identities(m)).size).toBe(2);
  });

  it("applies confirmed merges, but not across conflicting IDs", () => {
    const rows = [
      venue("Dumpling Den", { address: "8 Lantern St", neighborhood: "East", list: "A" }),
      venue("Dumpling Den", { list: "B", visitDate: "2031-03-03", cuisine: "Dumplings" }),
      venue("Pho Corner", { place: "synthetic-place-0002" }),
      venue("Pho Corner", { place: "synthetic-place-0003" }),
    ];
    const m = mergeVenues(rows);
    const [den, bare, pho, other] = identities(m);
    const out = applyVenueMerges(m, [[bare, den], [pho, other], [den, "gone"]]);
    expect(cards(out)).toEqual([["Dumpling Den", "East · Dumplings"], ["Pho Corner", null], ["Pho Corner", null]]);
    expect(out.entries[0].facets).toEqual({ city: null, lists: ["A", "B"], cuisine: ["Dumplings"], visited: "yes" });
    expect(out.counts).toEqual({ rows: 4, entries: 3, merged: 1, skipped: 0, ambiguous: 0 });
    expect(out.warnings).toEqual(["Confirmed merges naming an entry that is no longer there: 1.", "Confirmed merges not made because the place IDs differ: 1."]);
    expect(applyVenueMerges(mergeVenues([...rows].reverse()), [[den, bare]]).entries).toEqual(out.entries);
    expect(m.entries).toHaveLength(4);
  });
});

describe("what stays private", () => {
  const rows = [
    venue("Secret Supper", {
      address: "42 Hidden Way",
      city: "Springfield",
      neighborhood: "42 Hidden Way",
      cuisine: "https://maps.example.com/?cid=1234567",
      place: "https://maps.example.com/search?q=private",
      visitDate: "2031-09-09",
      rating: "private-rating",
      visited: "maybe-private",
    }),
    venue("42 Hidden Way", { address: "42 Hidden Way, Springfield" }),
    venue("12.34567, -98.76543"),
    venue("https://maps.example.com/?cid=7654321"),
    venue(""),
  ];

  it("keeps addresses, links, coordinates, dates and ratings out of what can be published or reported", () => {
    const m = mergeVenues(rows);
    expect(cards(m)).toEqual([["Secret Supper", null]]);
    expect(m.counts).toMatchObject({ rows: 5, entries: 1, skipped: 4 });
    const open = JSON.stringify([m.entries.map(({ name, subtitle, facets }) => ({ name, subtitle, facets })), m.warnings]);
    expect(open).not.toMatch(/Hidden|maps\.|2031|private|\d\.\d{3}/);
  });

  it("bounds names and subtitles", () => {
    const [e] = mergeVenues([venue("n".repeat(500), { neighborhood: "h".repeat(500), cuisine: "c".repeat(500) })]).entries;
    expect(e.name).toHaveLength(IMPORT_MAX_TEXT);
    expect(e.subtitle).toHaveLength(IMPORT_MAX_TEXT);
  });
});
