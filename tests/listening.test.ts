import { describe, expect, it } from "vitest";
import { toSheet } from "@/client/import";
import { detectListeningColumns, listeningFromSheet } from "@/client/listening";

const read = (raw: string[][]) => {
  const sheet = toSheet(raw);
  return listeningFromSheet(sheet, true, detectListeningColumns(sheet.rows[0]));
};

describe("listening history", () => {
  it("detects columns by header and ignores publication dates", () => {
    expect(detectListeningColumns(["Podcast Title", "Title", "Published", "Listened At", "Play Status", "Position", "Duration"])).toEqual({
      show: 0,
      episode: 1,
      date: 3,
      status: 4,
      position: 5,
      duration: 6,
    });
    expect(detectListeningColumns(["a", "b"])).toEqual({ show: null, episode: null, date: null, status: null, position: null, duration: null });
  });

  it("never reads unknown as unplayed", () => {
    const out = read([
      ["show", "episode", "status", "position", "duration"],
      ["S", "blank", "", "", ""],
      ["S", "zero", "", "0", "100"],
      ["S", "odd", "SECRET-STATUS", "50", "100"],
      ["S", "half", "", "50", "1:40"],
      ["S", "end", "", "100", "100"],
      ["S", "said", "Unplayed", "", ""],
      ["S", "done", "Completed", "", ""],
      ["S", "going", "In Progress", "", ""],
    ]);
    expect(out.rows.map((r) => [r.name, r.facets.status])).toEqual([
      ["blank", "unknown"],
      ["zero", "unknown"],
      ["odd", "unknown"],
      ["half", "partial"],
      ["end", "played"],
      ["said", "unplayed"],
      ["done", "played"],
      ["going", "partial"],
    ]);
    expect(out.warnings).toEqual(["Unrecognized statuses, left unknown: 1"]);
  });

  it("reads a yes/no played column without guessing what no means", () => {
    const out = read([
      ["episode", "played", "position", "duration"],
      ["a", "TRUE", "", ""],
      ["b", "FALSE", "", ""],
      ["c", "no", "30", "100"],
    ]);
    expect(out.rows.map((r) => r.facets.status)).toEqual(["played", "unknown", "partial"]);
    expect(out.warnings).toEqual(["Episodes without a show name: 3"]);
  });

  it("merges one episode's rows, keeps shows apart and reports what it dropped", () => {
    const out = read([
      ["show", "episode", "date", "status"],
      ["One", "Pilot", "2024-01-01", "unplayed"],
      ["One", "pilot", "2024-03-01", "played"],
      ["One", "Pilot", "31/12/2023", ""],
      ["Two", "Pilot", "", ""],
      ["One", "", "2024-01-01", "played"],
      ["One", "https://example.com/SECRET", "", ""],
    ]);
    expect(out.rows).toEqual([
      { identity: '["one","pilot"]', name: "Pilot", subtitle: "One", facets: { date: "2024-03-01T00:00:00.000Z", status: "played", position: null, duration: null } },
      { identity: '["two","pilot"]', name: "Pilot", subtitle: "Two", facets: { date: null, status: "unknown", position: null, duration: null } },
    ]);
    expect(out.duplicates).toBe(2);
    expect(out.skipped).toBe(2);
    expect(out.warnings).toEqual([
      "Skipped rows without a usable episode title: 2",
      "Repeated rows for an episode merged: 2",
      "Episodes marked both unplayed and listened to, counted as listened to: 1",
      "Dates that couldn't be read: 1",
    ]);
  });
});
