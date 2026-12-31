// Last.fm, switched on and served from fixtures: a long history read a page at a time and counted exactly,
// whatever interrupts it, and what is left when it is disconnected.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "@/domain/types";
import { db } from "@/server/db";
import { connectLastfm, disconnectLastfm, dropOldPlays, httpTransport, LastfmError, MAX_STORED_BYTES, MONTH_REQUESTS, RECENT_REQUESTS, startLastfmSync, storedBytes, syncStep, WINDOW } from "@/server/lastfm";
import { FakeLastfm, lastfmResponse, type Play } from "./lastfm-support";
import { call, freshDb, seedAccount, sessionFor, testEnv } from "./support";

// The registry reads this when it is imported, as a build does.
vi.hoisted(() => Object.assign(process.env, { SWIPESORT_SOURCES: "lastfm", LASTFM_API_KEY: "f".repeat(32) }));

const DAY = 86_400;
const NOW = Date.UTC(2026, 5, 1) / 1000;
let owner: string;

beforeEach(async () => {
  testEnv();
  owner = await seedAccount(await freshDb());
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in tests"))));
});

/** Steps until the run ends, skipping the waits. */
async function drain(api: FakeLastfm, max = 1000) {
  for (let i = 0; i < max; i++) {
    const s = await syncStep(owner, api);
    if (s.done) return s;
    if (s.run?.retry_at) await db().query("UPDATE music_runs SET retry_at = now() - interval '1 second'");
  }
  throw new Error("the run never ended");
}
async function sync(api: FakeLastfm, now = NOW) {
  await startLastfmSync(owner, now * 1000);
  return drain(api);
}
async function connected(plays: Play[], username = "listener") {
  await connectLastfm(owner, username);
  return new FakeLastfm({ [username]: plays });
}

const tracksOf = (plays: Play[]) => {
  const out = new Map<string, { plays: number; first: number; last: number }>();
  for (const p of plays) {
    const k = `${p.artist} / ${p.album ?? ""} / ${p.track}`;
    const c = out.get(k) ?? { plays: 0, first: Infinity, last: 0 };
    out.set(k, { plays: c.plays + 1, first: Math.min(c.first, p.at), last: Math.max(c.last, p.at) });
  }
  return Object.fromEntries([...out].sort());
};
/** The library's tracks, in the same terms. */
async function library() {
  const { rows } = await db().query<{ data: { title: string; plays: number; subtitle: string[]; firstWatched: string; lastWatched: string } }>("SELECT data FROM media_items WHERE unit = 'track' AND removed_at IS NULL");
  const at = (s: string) => Date.parse(s) / 1000;
  return Object.fromEntries(rows.map(({ data: d }) => [`${d.subtitle[0]} / ${d.subtitle[1] ?? ""} / ${d.title}`, { plays: d.plays, first: at(d.firstWatched), last: at(d.lastWatched) }] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}
const plays = async (unit: string) => Object.fromEntries((await db().query<{ title: string; plays: number }>("SELECT data->>'title' AS title, (data->>'plays')::int AS plays FROM media_items WHERE unit = $1 AND removed_at IS NULL ORDER BY 1", [unit])).rows.map((r) => [r.title, r.plays]));

/** A long history with quiet years, bursts, and several plays sharing a second. */
function longHistory(n: number): Play[] {
  let seed = 7;
  const rnd = (k: number) => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x6d2b79f5;
    return ((seed ^ (seed >>> 13)) >>> 0) % k;
  };
  const out: Play[] = [];
  let at = Date.UTC(2019, 0, 1) / 1000;
  for (let i = 0; i < n; i++) {
    at += rnd(20) === 0 ? 0 : rnd(2000) === 0 ? 200 * DAY : rnd(9000);
    const a = rnd(40);
    out.push({ at, artist: `Artist ${a}`, album: rnd(10) ? `Album ${a}-${rnd(3)}` : undefined, track: `Track ${rnd(12)}` });
  }
  return out.filter((p) => p.at < NOW);
}

describe("a long first import", () => {
  it("counts 10,000+ plays exactly through interruptions of every kind", async () => {
    const history = longHistory(12_500);
    expect(history.length).toBeGreaterThan(10_000);
    const api = await connected(history);
    api.playing = true;
    let n = 0;
    // Everything that can go wrong with a request, over and over.
    api.before = () => {
      n++;
      if (n % 11 === 0) throw new LastfmError("transient", "Last.fm returned 502");
      if (n % 17 === 0) throw new LastfmError("rate_limited", "slow down", 5);
      if (n % 23 === 0) throw new Error("the function was killed");
    };
    await startLastfmSync(owner, NOW * 1000);
    let done = false;
    let deaths = 0;
    for (let i = 0; i < 2000 && !done; i++) {
      // Now and then the transaction dies after its writes, before it commits.
      const dies = i % 13 === 5;
      const real = db();
      const spy = dies ? vi.spyOn(real, "transaction").mockImplementationOnce((fn) => Object.getPrototypeOf(real).transaction.call(real, async (tx: never) => (await fn(tx), deaths++, Promise.reject(new Error("connection lost"))))) : null;
      done = await syncStep(owner, api).then((s) => s.done, () => false);
      spy?.mockRestore();
      await db().query("UPDATE music_runs SET retry_at = NULL WHERE retry_at IS NOT NULL");
    }
    expect(done).toBe(true);
    expect(deaths).toBeGreaterThan(5);
    expect(await library()).toEqual(tracksOf(history));
    const artists = await plays("artist");
    expect(Object.values(artists).reduce((a, b) => a + b, 0)).toBe(history.length);
    expect(Object.values(await plays("album")).reduce((a, b) => a + b, 0)).toBe(history.filter((p) => p.album).length);
    expect((await db().query("SELECT phase, fetched FROM music_runs")).rows).toEqual([{ phase: "done", fetched: history.length }]);
    // Only the last day's plays are kept one by one.
    const { rows } = await db().query<{ min: number }>("SELECT min(at)::float8 AS min FROM music_plays");
    expect(rows[0].min === null || rows[0].min >= NOW - DAY).toBe(true);
    expect(api.calls.every((c) => c.to <= NOW && c.to - c.from <= WINDOW + 1 || c.from === 0)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("puts nothing in the library until it is whole", async () => {
    const api = await connected(longHistory(900));
    await startLastfmSync(owner, NOW * 1000);
    let s = await syncStep(owner, api);
    for (; s.run?.phase === "plays"; s = await syncStep(owner, api)) expect(await library()).toEqual({});
    expect(s.run?.phase).toBe("library");
    await syncStep(owner, api);
    expect(Object.keys(await library()).length).toBeGreaterThan(0);
  });
});

describe("counting", () => {
  const at = NOW - 40 * DAY;
  const song = (t: number, track = "Song"): Play => ({ at: t, artist: "A", album: "B", track });

  it.each([false, true])("counts repeats of one time and track across a page boundary (bounds inclusive: %s)", async (inclusive) => {
    // 199 plays, then the same one three times over: the second page starts in the middle of them.
    const history = [...Array.from({ length: 199 }, (_, i) => song(at + 1000 + i, `Later ${i % 5}`)), song(at), song(at), song(at), song(at, "Other")];
    const api = await connected(history);
    api.inclusive = inclusive;
    await sync(api);
    expect(api.calls.some((c) => c.page === 2)).toBe(true);
    expect(await library()).toEqual(tracksOf(history));
    expect((await plays("track")).Song).toBe(3);
  });

  it.each([false, true])("counts plays on a window's boundary once (bounds inclusive: %s)", async (inclusive) => {
    const edge = Date.UTC(2005, 0, 1) / 1000 + 180 * DAY * 10;
    const history = [edge - 1, edge - 1, edge, edge, edge, edge + 1].map((t) => song(t));
    const api = await connected(history);
    api.inclusive = inclusive;
    await sync(api);
    expect(api.calls.some((c) => c.to === edge) && api.calls.some((c) => c.from === edge - 1)).toBe(true);
    expect(await library()).toEqual(tracksOf(history));
  });

  it("applies a page once when two calls ask for it together, and when it is asked for again", async () => {
    const history = Array.from({ length: 450 }, (_, i) => song(at + i, `T${i % 3}`));
    const api = await connected(history);
    await startLastfmSync(owner, NOW * 1000);
    for (let i = 0; i < 200; i++) if ((await Promise.all([syncStep(owner, api), syncStep(owner, api), syncStep(owner, api)]))[2].done) break;
    expect(await library()).toEqual(tracksOf(history));
    expect(api.calls.length).toBeGreaterThan(new Set(api.calls.map((c) => JSON.stringify(c))).size);
  });

  it("reads a window again when a late play moves its pages", async () => {
    const history = Array.from({ length: 500 }, (_, i) => song(at + i * 60, `T${i % 7}`));
    const api = await connected(history);
    api.before = () => {
      // Lands on page one while page two is asked for: every later row moves down by one.
      if (api.calls.at(-1)!.page === 2 && history.length === 500) history.push(song(at + 490 * 60 + 5, "Late"));
    };
    await sync(api);
    expect(await library()).toEqual(tracksOf(history));
    expect((await plays("track")).Late).toBe(1);
  });

  it("gives up on a window that never settles, and the next run still counts exactly", async () => {
    const history = Array.from({ length: 500 }, (_, i) => song(at + i * 60, `T${i % 7}`));
    const api = await connected(history);
    api.before = () => void (api.calls.at(-1)!.page === 2 && history.push(song(at + 499 * 60 + history.length, "Late")));
    expect((await sync(api)).run).toMatchObject({ phase: "failed", error: expect.stringContaining("kept changing") });
    expect(await library()).toEqual({});
    api.before = null;
    expect((await sync(api)).run?.phase).toBe("done");
    expect(await library()).toEqual(tracksOf(history));
  });

  it("never takes a missing or wrong page for the end", async () => {
    const history = Array.from({ length: 450 }, (_, i) => song(at + i, `T${i % 3}`));
    const api = await connected(history);
    const real = api.recentTracks.bind(api);
    let wrong = 0;
    api.recentTracks = async (u, q) => {
      const r = await real(u, q);
      if (q.page === 2 && wrong < 2) return wrong++ ? { ...r, page: 1 } : { ...r, tracks: [] };
      return r;
    };
    await sync(api);
    expect(wrong).toBe(2);
    expect(await library()).toEqual(tracksOf(history));
  });
});

describe("refreshing", () => {
  const before = (d: number, track: string, album?: string): Play => ({ at: NOW - d * DAY, artist: "A", track, album });

  it("adds new and late plays, and counts nothing in the overlap twice", async () => {
    const history = [before(30, "Old"), before(0.5, "Twice"), before(0.5, "Twice"), before(0.9, "Edge")];
    const api = await connected(history);
    await sync(api);
    expect(await library()).toEqual(tracksOf(history));
    const first = api.calls.length;

    // A phone comes back online with yesterday's plays, one of them a third of the same second.
    history.push(before(0.5, "Twice"), before(0.7, "Late"), { at: NOW, artist: "A", track: "Bound" }, { at: NOW + DAY, artist: "A", track: "New" });
    await sync(api, NOW + 2 * DAY);
    expect(await library()).toEqual(tracksOf(history));
    expect(await plays("track")).toMatchObject({ Twice: 3, Late: 1, Bound: 1, New: 1, Old: 1 });
    // It asked only for what is new and the day before.
    expect(api.calls.slice(first).map((c) => [c.from, c.to])).toEqual([[NOW - DAY - 1, NOW + 2 * DAY]]);

    for (let i = 0; i < 3; i++) await sync(api, NOW + 2 * DAY + i);
    expect(await library()).toEqual(tracksOf(history));
  });

  it("doesn't count a play again because it has an album or an id now", async () => {
    const history = [before(0.5, "Song", "Album")];
    const api = await connected(history);
    await sync(api);
    history[0] = { ...history[0], album: "Album (Deluxe)", mbid: "00000001-0000-4000-8000-000000000000" };
    await sync(api, NOW + 60);
    expect(await plays("artist")).toEqual({ A: 1 });
    expect(await plays("track")).toEqual({ Song: 1 });
  });

  it("goes on from the last whole window after a run failed", async () => {
    const history = longHistory(3000);
    const api = await connected(history);
    api.before = (n) => {
      if (n > 40) throw new LastfmError("rejected", "Last.fm refused the request (10)");
    };
    expect((await sync(api)).run).toMatchObject({ phase: "failed", error: "Last.fm refused the request (10)" });
    api.before = null;
    const from = api.calls.length;
    await sync(api);
    expect(api.calls[from].from).toBeGreaterThan(Date.UTC(2018, 0, 1) / 1000);
    expect(await library()).toEqual(tracksOf(history));
  });

  it("isn't confused by a clock that went back", async () => {
    const history = [before(0.5, "Song"), before(1.5, "Earlier")];
    const api = await connected(history);
    await sync(api);
    await sync(api, NOW - 5 * DAY);
    await sync(api, NOW + 60);
    expect(await library()).toEqual(tracksOf(history));
  });
});

describe("the plays that are kept", () => {
  const rows = async () => (await db().query("SELECT 1 FROM music_plays")).rows.length;
  const age = (days: number) => db().query("UPDATE music_runs SET updated_at = now() - $1::int * interval '1 day'", [days]);
  const play = (d: number, track: string, p: Partial<Play> = {}): Play => ({ at: NOW - d * DAY, artist: "A", album: "B", track, ...p });

  it("are only the last day's once a sync is done, and none after a week without one", async () => {
    const api = await connected([play(30, "Old"), play(1.5, "Old"), play(0.5, "New"), play(0.4, "New")]);
    await sync(api);
    expect(await rows()).toBe(2);
    await age(6);
    await dropOldPlays();
    expect(await rows()).toBe(2);
    await age(8);
    const was = await library();
    await dropOldPlays();
    expect(await rows()).toBe(0);
    expect(await library()).toEqual(was);
  });

  it("can go without a refresh counting anything twice or missing what was sent late", async () => {
    const history = [play(30, "Old"), play(0.5, "Old"), play(0.5, "Twice"), play(0.5, "Twice"), play(0.5, "Twice", { album: "C" }), play(0.9, "Gone quiet")];
    const api = await connected(history);
    for (let i = 0; i < 4; i++) {
      await sync(api, NOW + i * 10 * DAY);
      expect(await library()).toEqual(tracksOf(history));
      expect(Object.values(await plays("artist"))).toEqual([history.length]);
      await age(8);
      // Someone else's sync is what clears them.
      if (i % 2) await dropOldPlays();
      const end = NOW + i * 10 * DAY;
      history.push({ ...play(0, "Late"), at: end - DAY / 3 }, { ...play(0, "Old"), at: end - DAY / 2 }, { ...play(0, "Next"), at: end + DAY });
    }
  });

  it("can go halfway through a window that was left, whether its run failed or waits", async () => {
    const history = longHistory(3000);
    for (const kind of ["rejected", "transient"] as const) {
      await disconnectLastfm(owner);
      const api = await connected(history);
      api.before = (n) => {
        if (n > 40) throw new LastfmError(kind, "no");
      };
      await startLastfmSync(owner, NOW * 1000);
      for (let i = 0; i < 41; i++) await syncStep(owner, api);
      expect((await db().query("SELECT phase, page > 1 AS midway FROM music_runs")).rows).toEqual([{ phase: kind === "rejected" ? "failed" : "plays", midway: true }]);
      expect(await rows()).toBeGreaterThan(200);
      await age(8);
      await dropOldPlays();
      expect(await rows()).toBe(0);
      api.before = null;
      await sync(api);
      expect(await library()).toEqual(tracksOf(history));
      if (kind === "transient") expect((await db().query("SELECT fetched FROM music_runs")).rows).toEqual([{ fetched: history.length }]);
    }
  });

  it("don't bring back a page that was on its way when they went", async () => {
    const history = Array.from({ length: 450 }, (_, i) => play(20 + i / 1440, `T${i % 3}`));
    const api = await connected(history);
    await startLastfmSync(owner, NOW * 1000);
    let dropped = false;
    api.before = async () => {
      if (dropped || api.calls.at(-1)!.page !== 2) return;
      dropped = true;
      await age(8);
      await dropOldPlays();
      expect(await rows()).toBe(0);
    };
    await drain(api);
    expect(dropped).toBe(true);
    expect(await library()).toEqual(tracksOf(history));
  });
});

describe("the limits in Last.fm's terms", () => {
  const month = (n = 0) => Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + n) / 1000;
  const used = (period: string, start: number, requests: number) => db().query("INSERT INTO lastfm_usage(period, start, requests) VALUES ($1, $2, $3)", [period, start, requests]);
  const bucket = (ago: number) => Math.floor((Date.now() / 1000 - ago) / 10) * 10;
  /** The real transport, with the fixtures at the other end. */
  const over = (api: FakeLastfm) => {
    vi.mocked(fetch).mockImplementation(async (url) => lastfmResponse(api, new URL(String(url))));
    return httpTransport();
  };
  const ask = (n: number) => Promise.allSettled(Array.from({ length: n }, () => httpTransport().recentTracks("listener", { from: 1, to: 2, page: 1, limit: 200 })));
  const refused = (r: PromiseSettledResult<unknown>[]) => r.flatMap((x) => (x.status === "rejected" ? [x.reason as LastfmError] : []));

  it("count every request before it is sent, answered or not", async () => {
    await connectLastfm(owner, "listener");
    const api = new FakeLastfm({ listener: longHistory(900) });
    api.before = (n) => {
      if (n % 5 === 0) throw new Error("connection lost");
    };
    const http = over(api);
    await startLastfmSync(owner, NOW * 1000);
    await drain({ recentTracks: http.recentTracks } as FakeLastfm);
    expect(await library()).toEqual(tracksOf(api.users.listener));
    const { rows } = await db().query<{ period: string; n: number }>("SELECT period, sum(requests)::int AS n FROM lastfm_usage GROUP BY 1 ORDER BY 1");
    expect(rows).toEqual([{ period: "month", n: api.calls.length }, { period: "recent", n: api.calls.length }]);
  });

  it("give the last requests of five minutes to as many as there are, however many ask at once", async () => {
    over(new FakeLastfm({ listener: [] }));
    await used("recent", bucket(330), 5000);
    await used("recent", bucket(290), 100);
    await used("recent", bucket(100), RECENT_REQUESTS - 102);
    const no = refused(await ask(6));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(no.map((e) => e.kind)).toEqual(Array(4).fill("waiting"));
    // Until the oldest of them is five minutes old.
    expect(no[0].retryAfter).toBeGreaterThan(10);
    expect(no[0].retryAfter).toBeLessThanOrEqual(30);
  });

  it("give the last request of the month to one, and say when there are more", async () => {
    over(new FakeLastfm({ listener: [] }));
    await used("month", month(), MONTH_REQUESTS - 1);
    await used("month", month(-1), MONTH_REQUESTS);
    const no = refused(await ask(3));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(no).toHaveLength(2);
    expect(no[0].retryAfter! + Date.now() / 1000).toBeCloseTo(month(1), -1);
    expect(no[0].message).toContain(`They reset on ${new Date(month(1) * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })} (UTC)`);
  });

  it("make a run wait where it is, without that counting as failing", async () => {
    await connectLastfm(owner, "listener");
    const api = new FakeLastfm({ listener: longHistory(900) });
    const http = over(api);
    await startLastfmSync(owner, NOW * 1000);
    for (let i = 0; i < 25; i++) await syncStep(owner, http);
    const asked = api.calls.length;
    await db().query("UPDATE lastfm_usage SET requests = $1 WHERE period = 'month'", [MONTH_REQUESTS]);
    for (let i = 0; i < 8; i++) {
      const s = await syncStep(owner, http);
      expect(s).toMatchObject({ done: false, run: { phase: "plays", error: expect.stringContaining("this month") } });
      expect(Date.parse(s.run!.retry_at!) / 1000).toBeCloseTo(month(1), -1);
      await syncStep(owner, http);
      await db().query("UPDATE music_runs SET retry_at = NULL");
    }
    expect(api.calls).toHaveLength(asked);
    await db().query("DELETE FROM lastfm_usage");
    await drain({ recentTracks: http.recentTracks } as FakeLastfm);
    expect(await library()).toEqual(tracksOf(api.users.listener));
  });

  it("stop an import before 50 MB is stored for everyone, and leave what was there", async () => {
    const api = await connected([{ at: NOW - DAY, artist: "A", track: "T" }]);
    await sync(api);
    const other = await seedAccount(db(), { books: [] });
    const fill = async (bytes: number) => {
      await db().query("DELETE FROM music_totals WHERE account_id = $1", [other]);
      const name = "(SELECT string_agg(md5(random()::text || i || j), '') FROM generate_series(1, 32) j)";
      await db().query(`INSERT INTO music_totals(account_id, unit, key, mbid, name, artist, artist_id, plays, first_played, last_played) SELECT $1, 'track', i::text, false, ${name}, 'A', 1, 1, 1, 1 FROM generate_series(1, $2::int) i`, [other, Math.floor(bytes / 1137)]);
    };
    // Room to ask for a page, but not for what turns out to be on it.
    await fill(MAX_STORED_BYTES - 1_150_000);
    expect(await storedBytes()).toBeLessThan(MAX_STORED_BYTES - 1024 * 1024);
    const long = () => Array.from({ length: 500 }, () => String.fromCharCode(0x4e00 + Math.floor(Math.random() * 20_000))).join("");
    api.users.listener.push(...Array.from({ length: 200 }, (_, i) => ({ at: NOW + i, artist: long(), album: long(), track: long() })));
    const before = await library();
    const asked = api.calls.length;
    expect((await sync(api, NOW + DAY)).run).toMatchObject({ phase: "failed", error: expect.stringContaining("50 MB") });
    expect(api.calls).toHaveLength(asked + 1);
    expect(await storedBytes()).toBeLessThan(MAX_STORED_BYTES);
    expect(await library()).toEqual(before);
    // Full: it doesn't even ask.
    await fill(MAX_STORED_BYTES - 100_000);
    expect((await sync(api, NOW + DAY)).run?.phase).toBe("failed");
    expect(api.calls).toHaveLength(asked + 1);
    // Room again: it goes on.
    await fill(0);
    expect((await sync(api, NOW + DAY)).run?.phase).toBe("done");
    expect(await library()).toEqual(tracksOf(api.users.listener));
  });
});

describe("when Last.fm says no", () => {
  it("waits out a rate limit without asking again, then goes on", async () => {
    const api = await connected([{ at: NOW - DAY, artist: "A", track: "T" }]);
    api.before = (n) => {
      if (n === 1) throw new LastfmError("rate_limited", "Last.fm asked us to slow down", 7);
    };
    await startLastfmSync(owner, NOW * 1000);
    const s = await syncStep(owner, api);
    expect(s).toMatchObject({ done: false, run: { phase: "plays", error: "Last.fm asked us to slow down" } });
    const wait = Date.parse(s.run!.retry_at!) - Date.now();
    expect(wait).toBeGreaterThan(5000);
    expect(wait).toBeLessThanOrEqual(7500);
    await syncStep(owner, api);
    expect(api.calls).toHaveLength(1);
    await drain(api);
    expect(await plays("track")).toEqual({ T: 1 });
  });

  it("backs off, and fails after six tries in a row", async () => {
    const api = await connected([]);
    api.before = () => {
      throw new LastfmError("transient", "Last.fm returned 500");
    };
    expect((await sync(api)).run).toMatchObject({ phase: "failed", error: "Last.fm returned 500" });
    expect(api.calls).toHaveLength(6);
  });

  it("fails at once for a name it doesn't know, and keeps the library", async () => {
    const api = await connected([{ at: NOW - DAY, artist: "A", track: "T" }]);
    await sync(api);
    api.users = {};
    expect((await sync(api, NOW + DAY)).run).toMatchObject({ phase: "failed", error: "Last.fm doesn't know that username" });
    expect(await plays("track")).toEqual({ T: 1 });
  });
});

describe("the connection", () => {
  const history: Play[] = Array.from({ length: 6 }, (_, i) => ({ at: NOW - i * DAY - 3600, artist: `Artist ${i % 2}`, album: "Album", track: `Track ${i}` }));

  /** A pile of tracks with a tier and a comparison in it. */
  async function pile(session: string) {
    const { items } = (await call("GET", "/api/library?unit=track", { session })).body;
    const id = (await call("POST", "/api/shelves", { session, body: { name: "Songs", question: "Which is better?", config: { ...defaultConfig(), unit: "track" } } })).body.id;
    const act = (revision: number, action: unknown) => call("POST", `/api/shelves/${id}/actions`, { session, body: { actionId: crypto.randomUUID(), revision, action } });
    expect((await act(0, { t: "tier", keys: [`m:${items[0].id}`], tier: "S" })).status).toBe(200);
    expect((await act(1, { t: "tier", keys: [`m:${items[1].id}`], tier: "B" })).status).toBe(200);
    const load = async () => {
      const { body } = await call("GET", `/api/shelves/${id}`, { session });
      return { items: body.items.length, live: body.entities.length, order: body.projection.order, tiers: body.events.map((e: { action: unknown }) => e.action) };
    };
    return { id, load };
  }

  it("keeps piles, items and decisions when it is removed, and stops the sync", async () => {
    const session = await sessionFor(db(), owner);
    const api = await connected(history);
    await sync(api);
    const p = await pile(session);
    const was = await p.load();
    expect(was).toMatchObject({ items: 6, live: 6 });

    // While a page is on its way: it comes back to a run that is over.
    await startLastfmSync(owner, (NOW + DAY) * 1000);
    history.push({ at: NOW + 60, artist: "Artist 0", track: "Unheard" });
    api.before = () => disconnectLastfm(owner);
    await syncStep(owner, api);
    api.before = null;
    const calls = api.calls.length;
    expect((await sync(api, NOW + 2 * DAY)).done).toBe(true);
    expect(api.calls).toHaveLength(calls);

    expect(await p.load()).toEqual(was);
    expect((await call("GET", "/api/me", { session })).body.connections.lastfm).toMatchObject({ state: "disconnected", connected: false, username: "listener" });
    // The listening itself is gone; only the library is left.
    expect((await db().query("SELECT 1 FROM music_plays UNION ALL SELECT 1 FROM music_totals")).rows).toEqual([]);

    // The same person again: the same items, counted from the start.
    await connectLastfm(owner, "listener");
    await sync(api, NOW + 2 * DAY);
    expect(await p.load()).toEqual({ ...was, items: 7, live: 7 });
    expect(await library()).toEqual(tracksOf(history));
    history.pop();
  });

  it("starts over for another username: shared titles keep their place, the rest are only hidden", async () => {
    const session = await sessionFor(db(), owner);
    const api = await connected(history);
    await sync(api);
    const p = await pile(session);
    const was = await p.load();

    await connectLastfm(owner, "someone_else");
    expect((await call("GET", "/api/me", { session })).body.connections.lastfm).toMatchObject({ state: "connected", username: "someone_else", lastSyncedAt: null });
    const theirs = [history[1], { ...history[1], at: NOW - 100 }, { at: NOW - 50, artist: "Theirs", track: "Only" }];
    api.users.someone_else = theirs;
    await sync(api);
    expect(await library()).toEqual(tracksOf(theirs));
    const now = await p.load();
    expect(now.live).toBe(2);
    expect(now.tiers).toEqual(was.tiers);

    // Back to the first: everything returns to where it was.
    await connectLastfm(owner, "listener");
    await sync(api);
    expect((await p.load()).order).toEqual(was.order);
    expect(await library()).toEqual(tracksOf(history));
  });

  it("takes a trimmed username and nothing else, over its own routes, and never signs anyone in", async () => {
    const session = await sessionFor(db(), owner);
    const connect = (username: unknown, s = session) => call("POST", "/api/connections/lastfm", { session: s, body: { username } });
    for (const bad of ["", " ", "a", "two words", "x".repeat(16), "a/b", "<b>", "é".repeat(4)]) expect((await connect(bad)).status, bad).toBe(422);
    expect((await call("GET", "/api/me", { session })).body.connections.lastfm).toEqual({ available: true, state: "none", connected: false, username: null, lastSyncedAt: null });
    expect((await connect("  Listener_1 ")).status).toBe(200);
    expect((await call("GET", "/api/me", { session })).body.connections.lastfm).toMatchObject({ state: "connected", username: "Listener_1" });
    // Typed again, whatever the case: nothing is thrown away.
    await db().query("UPDATE music_connections SET synced_to = 5");
    await connect("listener_1");
    expect((await db().query("SELECT username, synced_to::int AS synced_to FROM music_connections")).rows).toEqual([{ username: "Listener_1", synced_to: 5 }]);

    expect((await call("POST", "/api/account/link/lastfm", { session, body: {} })).status).toBe(404);
    expect((await call("DELETE", "/api/account/link/hardcover", { session, body: { confirmed: true } })).body.error).toBe("last_method");
    expect((await call("POST", "/api/connections/trakt", { session, body: { username: "x1" } })).status).toBe(404);
    expect((await call("DELETE", "/api/connections/lastfm", { session })).status).toBe(200);
    expect((await call("POST", "/api/sync/lastfm", { session, body: { action: "start" } })).body).toMatchObject({ connected: false, run: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("needs its key when it runs, not only when it was built", async () => {
    const session = await sessionFor(db(), owner);
    await connectLastfm(owner, "listener");
    vi.stubEnv("LASTFM_API_KEY", " ");
    testEnv();
    try {
      expect(() => httpTransport()).toThrow("Not found");
      expect((await call("POST", "/api/sync/lastfm", { session, body: { action: "start" } })).status).toBe(404);
      expect((await call("GET", "/api/me", { session })).body.connections.lastfm.available).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      testEnv();
    }
  });
});

describe("the key", () => {
  it("is in nothing the browser is sent", async () => {
    const session = await sessionFor(db(), owner);
    vi.mocked(fetch).mockResolvedValue(Response.json({ error: 10, message: `Invalid API key ${"f".repeat(32)}` }, { status: 403 }));
    const said = [];
    for (const [method, path, body] of [["POST", "/api/connections/lastfm", { username: "listener" }], ["POST", "/api/sync/lastfm", { action: "start" }], ["GET", "/api/sync/lastfm"], ["GET", "/api/me"]] as const) said.push((await call(method, path, { session, body })).body);
    expect(fetch).toHaveBeenCalledOnce();
    expect(said[1]).toMatchObject({ run: { phase: "failed", error: "Last.fm refused the request (10)" } });
    expect(JSON.stringify(said)).not.toContain("f".repeat(32));
  });
});

describe("the real transport, against canned answers", () => {
  const q = { from: 10, to: 20, page: 1, limit: 200 };
  const answer = (body: unknown, init?: ResponseInit) => vi.mocked(fetch).mockResolvedValueOnce(new Response(typeof body === "string" ? body : JSON.stringify(body), init));
  const attr = { user: "u", page: "1", perPage: "200", totalPages: "3", total: "401" };

  it("asks for one page and reads it, a lone play included", async () => {
    answer({ recenttracks: { track: { name: "One" }, "@attr": attr } });
    expect(await httpTransport().recentTracks("some one", q)).toEqual({ tracks: [{ name: "One" }], page: 1, totalPages: 3, total: 401 });
    const url = new URL(String(vi.mocked(fetch).mock.calls[0][0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ method: "user.getrecenttracks", format: "json", api_key: "f".repeat(32), user: "some one", from: "10", to: "20", page: "1", limit: "200" });
    answer({ recenttracks: { track: [], "@attr": { ...attr, totalPages: "0", total: "0" } } });
    expect(await httpTransport().recentTracks("u", q)).toEqual({ tracks: [], page: 1, totalPages: 0, total: 0 });
  });

  it.each([
    [{ error: 29, message: "Rate Limit Exceeded" }, { status: 200 }, { kind: "rate_limited", retryAfter: 30 }],
    ["slow down", { status: 429, headers: { "retry-after": "12" } }, { kind: "rate_limited", retryAfter: 12 }],
    [{ error: 8, message: "Operation failed" }, { status: 500 }, { kind: "transient" }],
    [{ error: 6, message: "User not found" }, { status: 404 }, { kind: "rejected", message: "Last.fm doesn't know that username" }],
    [{ error: 17, message: "Login required" }, { status: 403 }, { kind: "rejected", message: "That Last.fm account keeps its listening private" }],
    [{ error: 10, message: "Invalid API key" }, { status: 403 }, { kind: "rejected" }],
    ["<html>", { status: 200 }, { kind: "invalid" }],
    [{ recenttracks: { track: [] } }, { status: 200 }, { kind: "invalid" }],
  ])("reads %j as an error", async (body, init, want) => {
    answer(body, init);
    await expect(httpTransport().recentTracks("u", q)).rejects.toMatchObject(want);
  });

  it("never puts the key in an error", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error(`connect failed: api_key=${"f".repeat(32)}`));
    await expect(httpTransport().recentTracks("u", q)).rejects.toThrow(/^Last\.fm could not be reached$/);
  });
});
