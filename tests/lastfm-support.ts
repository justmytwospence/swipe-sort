// A stand-in for Last.fm: a listening history served the way `user.getRecentTracks` pages it. No test
// ever reaches the real service.
import { LastfmError, type LastfmTransport } from "@/server/lastfm";

export type Play = { at: number; artist: string; track: string; album?: string; mbid?: string };

export const lastfmRow = (p: Play) => ({
  artist: { mbid: "", "#text": p.artist },
  mbid: p.mbid ?? "",
  album: { mbid: "", "#text": p.album ?? "" },
  name: p.track,
  date: { uts: String(p.at), "#text": "" },
});

export class FakeLastfm implements LastfmTransport {
  calls: { username: string; from: number; to: number; page: number; limit: number }[] = [];
  /** Runs before a request is answered: change the history, or throw. */
  before: ((n: number) => void | Promise<void>) | null = null;
  playing = false;
  /** Whether plays at exactly `from` and `to` are listed; Last.fm doesn't say. */
  inclusive = false;
  constructor(public users: Record<string, Play[]>) {}

  async recentTracks(username: string, q: { from: number; to: number; page: number; limit: number }) {
    this.calls.push({ username, ...q });
    await this.before?.(this.calls.length);
    const history = this.users[username];
    if (!history) throw new LastfmError("rejected", "Last.fm doesn't know that username");
    const [lo, hi] = this.inclusive ? [q.from, q.to] : [q.from + 1, q.to - 1];
    const rows = history.filter((p) => p.at >= lo && p.at <= hi).sort((a, b) => b.at - a.at);
    const tracks: unknown[] = rows.slice((q.page - 1) * q.limit, q.page * q.limit).map(lastfmRow);
    if (this.playing) tracks.unshift({ ...lastfmRow({ at: 0, artist: "Now", track: "Playing" }), date: undefined, "@attr": { nowplaying: "true" } });
    return { tracks, page: q.page, totalPages: Math.ceil(rows.length / q.limit), total: rows.length };
  }
}
