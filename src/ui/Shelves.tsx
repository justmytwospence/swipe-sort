"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { useLibrary, useMe, useSync, type Me } from "@/client/library";
import { useShelves, type ShelfSummary } from "@/client/shelves";
import { TEMPLATES } from "@/domain/templates";
import { copyForUnit } from "./copy";
import { EntityCover } from "./Cover";
import { ago } from "./Shell";
import "./shelves.css";

/** A pile's quiet type label: "Books", "Movies", "TV · Seasons", "Imported list". */
export function typeLabel(unit: ShelfSummary["unit"] | undefined): string {
  const c = copyForUnit(unit ?? "book");
  return c.type === "TV" ? `TV · ${c.label}` : c.type;
}

/** Which sources this account has ever connected (an unknown account counts as a book reader). */
function sources(me: Me | null) {
  const c = me?.connections;
  if (!c) return { books: true, screen: false, any: true };
  const books = c.hardcover?.state !== "none";
  const screen = !!c.trakt && c.trakt.state !== "none";
  return { books, screen, any: books || screen };
}

export function Shelves() {
  const { shelves, error } = useShelves();
  const me = useMe();
  const sync = useSync();
  const src = sources(me);
  const library = useLibrary();
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const searching = term.length > 0;
  const filtered = useMemo(() => (shelves ?? []).filter((s) => s.name.toLowerCase().includes(term)), [shelves, term]);
  const recent = searching ? null : (filtered[0] ?? null);
  const rows = searching ? filtered : filtered.slice(1);
  // "Bringing in your library" only while a linked Hardcover library has never finished its first sync.
  const hc = me?.connections?.hardcover;
  const importing = !!me && !!hc && hc.state === "connected" && !hc.lastSyncedAt;
  const bookCount = library.books.filter((b) => !b.removed).length;
  const showBooks = src.books || bookCount > 0;

  return (
    <div className="page">
      <div className="page-inner shelves">
        <header className="page-head">
          <div>
            <h1>Piles</h1>
            <p className="count num">{showBooks && library.loaded ? `${bookCount} books in your library` : "\u00a0"}</p>
          </div>
          <div className="shelves-tools">
            {(shelves?.length ?? 0) > 4 && (
              <label className="search">
                <Search size={16} />
                <input className="input" placeholder="Find a pile" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a pile" />
              </label>
            )}
            <Link className="btn primary" href="/new">
              <Plus size={16} /> New pile
            </Link>
          </div>
        </header>

        {error && <p className="muted">{error}</p>}
        {!shelves && !error && <ShelvesSkeleton />}
        {shelves && !shelves.length && (
          <div className="shelves-empty">
            <h2>{importing ? "Bringing in your library…" : "No piles yet"}</h2>
            <p className="muted">
              {importing
                ? `${sync.status?.run?.fetched ?? 0} books so far. Your first pile, All read, appears as soon as the import finishes.`
                : src.any
                  ? `A pile is any set of ${src.books && !src.screen ? "books" : src.screen && !src.books ? "movies or shows" : "books, movies or shows"} you want to rank against each other.`
                  : "A pile is any list you want to rank, two at a time. Import a spreadsheet of anything, or connect Hardcover or Trakt to rank your books, movies and TV."}
            </p>
            {!importing && !src.any && (
              <div className="shelves-empty-actions">
                <Link className="btn primary" href="/new?type=item">
                  Import file
                </Link>
                <Link className="btn" href="/account">
                  Connect a service
                </Link>
              </div>
            )}
          </div>
        )}

        {recent && <RecentShelf shelf={recent} />}

        {rows.length > 0 && (
          <section className="shelf-rows" aria-label="Your piles">
            {rows.map((s) => (
              <ShelfRow key={s.id} shelf={s} />
            ))}
          </section>
        )}

        {searching && shelves && shelves.length > 0 && !filtered.length && (
          <div className="shelves-empty">
            <h2>No matching piles</h2>
            <button className="btn small" onClick={() => setQ("")}>
              Clear
            </button>
          </div>
        )}

        <section className="templates" aria-labelledby="start">
          <h2 id="start">Start from a template</h2>
          <ul className="template-list">
            {showBooks &&
              TEMPLATES.map((t) => (
                <li key={t.id}>
                  <Link href={`/new?template=${t.id}`}>{t.name}</Link>
                  <span className="muted"> {t.blurb}</span>
                </li>
              ))}
            {src.screen && (
              <>
                <li>
                  <Link href="/new?type=movie">Movies</Link>
                  <span className="muted"> Every movie from Trakt, watched or not.</span>
                </li>
                <li>
                  <Link href="/new?type=show">TV shows</Link>
                  <span className="muted"> Shows, seasons or episodes from Trakt.</span>
                </li>
              </>
            )}
            <li>
              <Link href="/new?type=item">Import file</Link>
              <span className="muted"> A list of anything from a spreadsheet.</span>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}

function RecentShelf({ shelf }: { shelf: ShelfSummary }) {
  const top = shelf.top.slice(0, 8);
  const copy = copyForUnit(shelf.unit ?? "book");
  return (
    <section className="recent" aria-label={`Recent pile: ${shelf.name}`}>
      <div className="recent-top">
        <div className="recent-copy">
          <h2>
            <Link href={`/s/${shelf.id}`}>{shelf.name}</Link>
          </h2>
          <p className="question">{shelf.question}</p>
          <p className="meta num">
            <span className="pile-type">{typeLabel(shelf.unit)}</span> · {shelf.placed} of {shelf.size} ranked · Last active {ago(shelf.lastActiveAt)}
          </p>
        </div>
        <div className="recent-actions">
          {shelf.size >= 2 ? (
            <Link className="btn primary" href={`/s/${shelf.id}?view=play`}>
              Compare
            </Link>
          ) : (
            <Link className="btn primary" href={`/s/${shelf.id}/edit`}>
              Edit pile
            </Link>
          )}
          <Link className="btn" href={`/s/${shelf.id}`}>
            Open pile
          </Link>
        </div>
      </div>
      {top.length > 0 && (
        <ol className="strip" aria-label={shelf.preview ? `${copy.Many} on ${shelf.name}` : `Top of ${shelf.name}`}>
          {top.map((e, i) => (
            <li key={e.key}>
              <EntityCover entity={e} eager />
              {!shelf.preview && <span className="strip-rank num">{i + 1}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function ShelfRow({ shelf }: { shelf: ShelfSummary }) {
  const top = shelf.top[0];
  return (
    <Link href={`/s/${shelf.id}`} className="shelf-row">
      <span className="row-thumb">{top ? <EntityCover entity={top} /> : null}</span>
      <span className="row-name">
        <span className="row-title">{shelf.name}</span>
        <span className="pile-type">{typeLabel(shelf.unit)}</span>
      </span>
      <span className="row-counts num">
        {shelf.placed} of {shelf.size} ranked{shelf.unplaced ? ` · ${shelf.unplaced} new` : ""}
      </span>
      <span className="row-time faint">{ago(shelf.lastActiveAt)}</span>
    </Link>
  );
}

function ShelvesSkeleton() {
  return (
    <div className="shelves-skeleton" aria-hidden>
      <div className="sk-recent" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="sk-row" />
      ))}
    </div>
  );
}
