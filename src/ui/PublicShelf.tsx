import type { CSSProperties } from "react";
import { TIERS, type PublicEntry, type PublicShelf as PublicShelfData, type Tier } from "@/domain/types";
import { Cover } from "./Cover";
import "./public.css";

const img = (url: string) => ({ url, color: null, width: null, height: null });

function EntryCover({ e, eager }: { e: PublicEntry; eager?: boolean }) {
  return (
    <span className="pub-cover">
      <Cover image={e.covers[0] ? img(e.covers[0].url) : null} title={e.title} author={e.authors[0]} eager={eager} />
      {e.members > 1 && <span className="pub-members" aria-hidden>{e.members}</span>}
    </span>
  );
}

const byline = (e: PublicEntry) => e.authors.join(", ");
const members = (e: PublicEntry) => (e.members > 1 ? ` (${e.members} books)` : "");

function RankList({ entries, start }: { entries: PublicEntry[]; start: number }) {
  return (
    <ol className="pub-list" role="list" start={start}>
      {entries.map((e, i) => (
        <li key={i} className="pub-row">
          <span className="pub-n num">{e.rank}</span>
          <EntryCover e={e} eager={i < 8} />
          <span className="pub-row-text">
            <span className="pub-title serif">{e.title}</span>
            {byline(e) && <span className="pub-by">{byline(e)}</span>}
            {e.members > 1 && <span className="pub-by num">{e.members} books</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function TierRows({ entries }: { entries: PublicEntry[] }) {
  const groups = TIERS.map((t) => [t, entries.filter((e) => e.tier === t)] as [Tier, PublicEntry[]]).filter(([, g]) => g.length);
  return (
    <div className="pub-tiers">
      {groups.map(([t, g]) => (
        <section key={t} className="pub-tier" style={{ "--tc": `var(--t-${t})` } as CSSProperties} aria-label={`Tier ${t}`}>
          <h2 className="pub-tab">{t}</h2>
          <ul className="pub-mosaic">
            {g.map((e, i) => (
              <li key={i} title={`${e.title}${byline(e) ? ` — ${byline(e)}` : ""}`}>
                <EntryCover e={e} />
                <span className="pub-sr">
                  {e.title}
                  {members(e)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The shelf itself, without page chrome. The sharing dialog previews exactly this. */
export function PublicBody({ shelf }: { shelf: PublicShelfData }) {
  const ranked = shelf.scope.kind !== "tiers";
  return (
    <div className="pub-body">
      <header className="pub-head">
        <p className="eyebrow">{shelf.scope.kind === "tiers" ? "Tier list" : shelf.scope.kind === "top" ? `Top ${shelf.scope.n}` : "Ranking"}</p>
        <h1 className="pub-h1">{shelf.title}</h1>
        {shelf.question && <p className="pub-q">{shelf.question}</p>}
      </header>
      {!shelf.entries.length && <p className="muted pub-empty">Nothing in this pile yet.</p>}
      {ranked ? <RankList entries={shelf.entries} start={1} /> : <TierRows entries={shelf.entries} />}
    </div>
  );
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

export function PublicShelf({ shelf, takedownEmail }: { shelf: PublicShelfData; takedownEmail: string | null }) {
  void takedownEmail;
  return (
    <div className="public">
      <main className="pub-page">
        <PublicBody shelf={shelf} />
        <footer className="pub-foot">
          <p>
            Made with <a href="/">SwipeSort</a> · <a href="/methodology">Methodology</a> · Book data from{" "}
            <a href="https://hardcover.app" rel="noreferrer noopener" target="_blank">
              Hardcover
            </a>
          </p>
          <p>
            <a href="/copyright">Copyright &amp; takedown</a> · Published {fmt(shelf.publishedAt)}
          </p>
        </footer>
      </main>
    </div>
  );
}
