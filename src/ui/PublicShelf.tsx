import type { CSSProperties, ReactNode } from "react";
import { TIERS, type AnyPublicShelf, type PublicEntry, type PublicMediaEntry, type Tier } from "@/domain/types";
import { sourceLink, sourceOf, sourceSpec } from "@/domain/registry";
import { Attribution } from "./Attribution";
import { copyForUnit } from "./copy";
import { Cover } from "./Cover";
import "./public.css";

export type Poster = (imageId: string) => string | null;

/** What one row or tile shows, whatever the unit. */
type View = { title: string; by: string; cover: string | null; members: number; sub: string | null; href?: string | null };

const seasonLabel = (n: number | null | undefined) => (n === 0 ? "Specials" : n != null ? `Season ${n}` : null);
const code = (s: number | null | undefined, e: number | null | undefined) => (s != null && e != null ? `S${String(s).padStart(2, "0")}E${String(e).padStart(2, "0")}` : null);

function viewOf(unit: AnyPublicShelf["unit"], e: PublicEntry | PublicMediaEntry, poster: Poster): View {
  if ("covers" in e) return { title: e.title, by: e.authors.join(", "), cover: e.covers[0]?.url ?? null, members: e.members, sub: e.members > 1 ? `${e.members} books` : null };
  const cover = e.poster ? poster(e.poster.imageId) : null;
  switch (unit) {
    case "season":
      return { title: e.show ?? e.title, by: seasonLabel(e.season) ?? e.title, cover, members: 1, sub: null };
    case "episode":
      return { title: e.title, by: [e.show, code(e.season, e.episode)].filter(Boolean).join(" · "), cover, members: 1, sub: null };
    case "item":
      return { title: e.title, by: (e.subtitle ?? []).join(" · "), cover, members: 1, sub: null };
    case "artist":
    case "album":
    case "track":
      return { title: e.title, by: e.show ?? "", cover, members: 1, sub: null, href: sourceLink(sourceOf(unit), unit, { artist: e.show ?? e.title, title: e.title }) };
    default:
      return { title: e.title, by: e.year != null ? String(e.year) : "", cover, members: 1, sub: null };
  }
}

function EntryCover({ v, eager }: { v: View; eager?: boolean }) {
  return (
    <span className="pub-cover">
      <Cover image={v.cover ? { url: v.cover, color: null, width: null, height: null } : null} title={v.title} author={v.by.split(", ")[0] || undefined} eager={eager} />
      {v.members > 1 && <span className="pub-members" aria-hidden>{v.members}</span>}
    </span>
  );
}

/** The entry's page at its source, for the sources that must be linked. */
const Linked = ({ v, children }: { v: View; children: ReactNode }) =>
  v.href ? (
    <a href={v.href} rel="noreferrer noopener" target="_blank">
      {children}
    </a>
  ) : (
    children
  );

type Row = { e: PublicEntry | PublicMediaEntry; v: View };

function RankList({ rows, start }: { rows: Row[]; start: number }) {
  return (
    <ol className="pub-list" role="list" start={start}>
      {rows.map(({ e, v }, i) => (
        <li key={i} className="pub-row">
          <span className="pub-n num">{e.rank}</span>
          <EntryCover v={v} eager={i < 8} />
          <span className="pub-row-text">
            <span className="pub-title serif">
              <Linked v={v}>{v.title}</Linked>
            </span>
            {v.by && <span className="pub-by">{v.by}</span>}
            {v.sub && <span className="pub-by num">{v.sub}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function TierRows({ rows }: { rows: Row[] }) {
  const groups = TIERS.map((t) => [t, rows.filter((r) => r.e.tier === t)] as [Tier, Row[]]).filter(([, g]) => g.length);
  return (
    <div className="pub-tiers">
      {groups.map(([t, g]) => (
        <section key={t} className="pub-tier" style={{ "--tc": `var(--t-${t})` } as CSSProperties} aria-label={`Tier ${t}`}>
          <h2 className="pub-tab">{t}</h2>
          <ul className="pub-mosaic">
            {g.map(({ v }, i) => (
              <li key={i} title={`${v.title}${v.by ? ` — ${v.by}` : ""}`}>
                <Linked v={v}>
                  <EntryCover v={v} />
                  <span className="pub-sr">
                    {v.title}
                    {v.members > 1 ? ` (${v.members} books)` : ""}
                    {v.members === 1 && v.by && !v.sub ? ` — ${v.by}` : ""}
                  </span>
                </Linked>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/**
 * The pile itself, without page chrome. The sharing dialog previews exactly this. `poster` maps a
 * public poster id to the address its image loads from: the public artwork route on a published page,
 * the owner's own artwork route in the preview. `children` go between the heading and the entries.
 */
export function PublicBody({ shelf, poster = () => null, empty, children }: { shelf: AnyPublicShelf; poster?: Poster; empty?: string; children?: ReactNode }) {
  const ranked = shelf.scope.kind !== "tiers";
  const copy = copyForUnit(shelf.unit);
  const rows: Row[] = (shelf.entries as (PublicEntry | PublicMediaEntry)[]).map((e) => ({ e, v: viewOf(shelf.unit, e, poster) }));
  const eyebrow = copy.isBook
    ? shelf.scope.kind === "tiers" ? "Tier list" : shelf.scope.kind === "top" ? `Top ${shelf.scope.n}` : "Ranking"
    : shelf.scope.kind === "tiers" ? `${copy.One} tier list` : shelf.scope.kind === "top" ? `Top ${shelf.scope.n} ${copy.plural}` : `Ranking of ${copy.count(rows.length)}`;
  return (
    <div className="pub-body">
      <header className="pub-head">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="pub-h1">{shelf.title}</h1>
        {shelf.question && <p className="pub-q">{shelf.question}</p>}
      </header>
      {children}
      {!rows.length && <p className="muted pub-empty">{empty ?? (copy.isBook ? "Nothing in this pile yet." : `No ${copy.plural} in this pile yet.`)}</p>}
      {ranked ? <RankList rows={rows} start={1} /> : <TierRows rows={rows} />}
    </div>
  );
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

/** Where a published page's data comes from, in the footer. */
export function Credit({ unit }: { unit: AnyPublicShelf["unit"] }) {
  const link = (href: string, name: string) => (
    <a href={href} rel="noreferrer noopener" target="_blank">
      {name}
    </a>
  );
  if (!unit) return <> · Book data from {link("https://hardcover.app", "Hardcover")}</>;
  const source = sourceOf(unit);
  if (source !== "trakt")
    return sourceSpec(source).attribution ? (
      <>
        {" · "}
        <Attribution source={source} />
      </>
    ) : null;
  return (
    <>
      {" "}
      · Movie and TV data and posters from {link("https://trakt.tv", "Trakt")}. SwipeSort uses Trakt but is not endorsed or certified by Trakt
    </>
  );
}

export function PublicShelf({ shelf, takedownEmail, poster }: { shelf: AnyPublicShelf; takedownEmail: string | null; poster?: Poster }) {
  void takedownEmail;
  return (
    <div className="public">
      <main className="pub-page">
        <PublicBody shelf={shelf} poster={poster} />
        <footer className="pub-foot">
          <p>
            Made with <a href="/">SwipeSort</a> · <a href="/methodology">Methodology</a>
            <Credit unit={shelf.unit} />
          </p>
          <p>
            <a href="/copyright">Copyright &amp; takedown</a> · Published {fmt(shelf.publishedAt)}
          </p>
        </footer>
      </main>
    </div>
  );
}
