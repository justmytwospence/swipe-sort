// @vitest-environment jsdom
// The public page and the sharing dialog speak each pile's own words and never invent an image source.
import "fake-indexeddb/auto";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PublicMediaShelf } from "@/domain/types";
import { PublicBody, PublicShelf } from "@/ui/PublicShelf";
import { ShareDialog } from "@/ui/Share";
import { installDomPolyfills } from "./ui-support";

beforeEach(() => installDomPolyfills());
afterEach(cleanup);

const shelf = (unit: PublicMediaShelf["unit"], entries: PublicMediaShelf["entries"], scope: PublicMediaShelf["scope"] = { kind: "ranking" }): PublicMediaShelf => ({
  title: "Mine",
  question: null,
  scope,
  unit,
  entries,
  publishedAt: new Date(0).toISOString(),
});
const ID = "a".repeat(32);

describe("public page for movie, TV and imported piles", () => {
  it("shows movie year, a poster from the given route only, and the Trakt credit", () => {
    const poster = (id: string) => `/api/share/TOKEN/artwork/${id}`;
    const { container } = render(<PublicShelf shelf={shelf("movie", [{ rank: 1, tier: null, title: "Arrival", year: 2016, poster: { imageId: ID } }])} takedownEmail={null} poster={poster} />);
    expect(screen.getByText("Arrival", { selector: ".pub-title" })).toBeTruthy();
    expect(screen.getByText("2016", { selector: ".pub-by" })).toBeTruthy();
    expect(container.querySelector("img")!.getAttribute("src")).toBe(`/api/share/TOKEN/artwork/${ID}`);
    expect(screen.getByText("Ranking of 1 movie")).toBeTruthy();
    expect(container.querySelector(".pub-foot")!.textContent).toContain("not endorsed or certified by Trakt");
    expect(container.querySelector(".pub-foot")!.textContent).not.toContain("Hardcover");
  });

  it("renders no image without a poster route, and typesets instead", () => {
    const { container } = render(<PublicBody shelf={shelf("movie", [{ rank: 1, tier: null, title: "Arrival", year: 2016, poster: { imageId: ID } }])} />);
    expect(container.querySelector("img")).toBeNull();
  });

  it("names a season's show and number and an episode's code", () => {
    render(
      <PublicBody
        shelf={shelf("episode", [
          { rank: 1, tier: null, title: "Half Loop", show: "Severance", season: 1, episode: 2, poster: null },
          { rank: 2, tier: null, title: "Pilot", show: "Lost", season: 0, episode: 1, poster: null },
        ])}
      />,
    );
    expect(screen.getByText("Severance · S01E02", { selector: ".pub-by" })).toBeTruthy();
    expect(screen.getByText("Lost · S00E01", { selector: ".pub-by" })).toBeTruthy();
    cleanup();
    render(<PublicBody shelf={shelf("season", [{ rank: 1, tier: null, title: "Specials", show: "Severance", season: 0, poster: null }])} />);
    expect(screen.getByText("Severance", { selector: ".pub-title" })).toBeTruthy();
    expect(screen.getByText("Specials", { selector: ".pub-by" })).toBeTruthy();
  });

  it("imported items show subtitle lines and no credit or image", () => {
    const { container } = render(<PublicShelf shelf={shelf("item", [{ rank: 1, tier: null, title: "Blue", subtitle: ["Joni Mitchell"] }])} takedownEmail={null} />);
    expect(screen.getByText("Joni Mitchell", { selector: ".pub-by" })).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".pub-foot")!.textContent).not.toMatch(/Hardcover|Trakt/);
  });

  it("uses the unit's noun for tiers, top lists and empty piles", () => {
    render(<PublicBody shelf={shelf("show", [], { kind: "top", n: 5 })} />);
    expect(screen.getByText("Top 5 shows")).toBeTruthy();
    expect(screen.getByText("No shows in this pile yet.")).toBeTruthy();
    cleanup();
    render(<PublicBody shelf={shelf("movie", [{ rank: null, tier: "S", title: "Heat", year: 1995, poster: null }], { kind: "tiers" })} />);
    expect(screen.getByText("Movie tier list")).toBeTruthy();
    expect(screen.getByLabelText("Tier S")).toBeTruthy();
  });
});

describe("share dialog wording", () => {
  const dialog = (unit: "book" | "movie" | "item") =>
    render(<ShareDialog unit={unit} open onClose={() => {}} shelfId="x" shelfName="Pile" question="Q?" topN={5} publishing current={null} onChanged={() => {}} />);

  it("names the unit and drops the Hardcover privacy switch for non-books", () => {
    dialog("movie");
    expect(screen.getByText("I've checked the movies that will be visible")).toBeTruthy();
    expect(screen.queryByText(/Hardcover/)).toBeNull();
    expect(screen.getByText(/Watch dates, play counts, ratings, your watchlist/)).toBeTruthy();
    cleanup();
    dialog("item");
    expect(screen.getByText(/Images from your file/)).toBeTruthy();
    cleanup();
    dialog("book");
    expect(screen.getByText("I've checked the books that will be visible")).toBeTruthy();
    expect(screen.getByText(/private or followers-only on Hardcover/)).toBeTruthy();
  });
});
