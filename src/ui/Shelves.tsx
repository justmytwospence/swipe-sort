"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Book, BookOpen, ChevronRight, FileSpreadsheet, Files, Film, GraduationCap, Library, Music, Plus, Search, SlidersHorizontal, Tags, Tv, type LucideIcon } from "lucide-react";
import { useLibrary, useMe, useSync, type Me } from "@/client/library";
import { useShelves, type ShelfSummary } from "@/client/shelves";
import { TEMPLATES } from "@/domain/templates";
import { mediaCopy, watchStatusesFor } from "@/domain/media";
import { collectionsOf, collectionUnits, CONNECTION_IDS, sourceSpec, type Collection, type ConnectionId, type SourceId } from "@/domain/registry";
import { UnitCredit } from "./UnitCredit";
import { copyForUnit, typeLabel } from "./copy";
import { EntityCover } from "./Cover";
import { PageHeader } from "./primitives";
import { ago } from "./Shell";
import "./shelves.css";

/** The services this account has ever connected (an unknown account counts as a book reader). */
function connected(me: Me | null): ConnectionId[] {
  const c = me?.connections;
  if (!c) return ["hardcover"];
  return CONNECTION_IDS.filter((id) => c[id] && c[id].state !== "none");
}

const either = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words.at(-1)}` : words.join());

/** What those services bring, for a sentence: "books", "movies or shows", "books, movies or shows". */
const kinds = (ids: SourceId[]) => either(ids.flatMap(collectionsOf).map((c) => mediaCopy(collectionUnits(c)[0]).plural));

const COLLECTION_ICONS: Partial<Record<Collection, LucideIcon>> = { movies: Film, tv: Tv, music: Music };

/** The home tile for one collection of a service: "Movies", or "TV shows" where it holds several units. */
function collectionTile(source: SourceId, c: Collection) {
  const units = collectionUnits(c);
  const copies = units.map(mediaCopy);
  const [first] = copies;
  const plurals = either(copies.map((x) => x.plural));
  const from = `from ${sourceSpec(source).label}`;
  return {
    href: `/new?type=${units[0]}`,
    name: units.length > 1 ? `${first.type} ${first.plural}` : first.label,
    blurb: units.length > 1 ? `${plurals.charAt(0).toUpperCase()}${plurals.slice(1)} ${from}.` : `Every ${first.singular} ${from}${watchStatusesFor(units[0]).length ? ", watched or not" : ""}.`,
    icon: COLLECTION_ICONS[c] ?? Library,
  };
}

export function Shelves() {
  const { shelves, error } = useShelves();
  const me = useMe();
  const sync = useSync();
  const services = connected(me);
  const library = useLibrary();
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const searching = term.length > 0;
  const filtered = useMemo(() => (shelves ?? []).filter((s) => s.name.toLowerCase().includes(term)), [shelves, term]);
  // "Bringing in your library" only while a linked Hardcover library has never finished its first sync.
  const hc = me?.connections?.hardcover;
  const importing = !!me && !!hc && hc.state === "connected" && !hc.lastSyncedAt;
  const bookCount = library.books.filter((b) => !b.removed).length;
  const showBooks = services.includes("hardcover") || bookCount > 0;

  return (
    <div className="page">
      <div className="page-inner shelves">
        <PageHeader
          title="Piles"
          count={shelves ? pileCount(shelves.length, searching ? filtered.length : null) : "\u00a0"}
          actions={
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
          }
        />

        {error && <p className="muted">{error}</p>}
        {!shelves && !error && <ShelvesSkeleton />}
        {shelves && !shelves.length && (
          <div className="shelves-empty">
            <h2>{importing ? "Bringing in your library…" : "No piles yet"}</h2>
            <p className="muted">
              {importing
                ? `${sync.status?.run?.fetched ?? 0} books so far. Your first pile, All read, appears as soon as the import finishes.`
                : services.length
                  ? `A pile is any set of ${kinds(services)} you want to rank against each other.`
                  : "A pile is any list you want to rank, two at a time. Import a spreadsheet of anything, or connect Hardcover or Trakt to rank your books, movies and TV."}
            </p>
            {!importing && !services.length && (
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

        {filtered.length > 0 && (
          <section className="pile-grid" aria-label="Your piles">
            {filtered.map((s) => (
              <PileCard key={s.id} shelf={s} />
            ))}
          </section>
        )}
        <UnitCredit units={filtered.map((s) => s.unit)} />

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
          <ul className="template-grid">
            {showBooks && TEMPLATES.map((t) => <TemplateTile key={t.id} href={`/new?template=${t.id}`} name={t.name} blurb={t.blurb} icon={TEMPLATE_ICONS[t.id] ?? BookOpen} />)}
            {services
              .filter((id) => id !== "hardcover")
              .flatMap((id) => collectionsOf(id).map((c) => <TemplateTile key={c} {...collectionTile(id, c)} />))}
            <TemplateTile href="/new?type=item" name="Import file" blurb="A list of anything from a spreadsheet." icon={FileSpreadsheet} />
          </ul>
        </section>
      </div>
    </div>
  );
}

const pileCount = (total: number, shown: number | null) => {
  const piles = (n: number) => `${n} pile${n === 1 ? "" : "s"}`;
  return shown === null ? piles(total) : `${shown} of ${piles(total)}`;
};

const TEMPLATE_ICONS: Record<string, LucideIcon> = {
  fiction: BookOpen,
  nonfiction: GraduationCap,
  novellas: Book,
  "short-stories": Files,
  series: Library,
  genre: Tags,
  blank: SlidersHorizontal,
};

function TemplateTile({ href, name, blurb, icon: Icon }: { href: string; name: string; blurb: string; icon: LucideIcon }) {
  return (
    <li>
      <Link href={href} className="template-tile">
        <Icon className="template-icon" size={20} aria-hidden />
        <span className="template-copy">
          <span className="template-name">{name}</span>
          <span className="template-blurb">{blurb}</span>
        </span>
        <ChevronRight className="template-chevron" size={16} aria-hidden />
      </Link>
    </li>
  );
}

const PREVIEW_SLOTS = 4;

function PileCard({ shelf }: { shelf: ShelfSummary }) {
  const top = shelf.top.slice(0, PREVIEW_SLOTS);
  const copy = copyForUnit(shelf.unit ?? "book");
  const titleId = `pile-${shelf.id}`;
  return (
    <article className="pile-card" aria-labelledby={titleId}>
      <div className="pile-card-copy">
        <h2 id={titleId}>
          <Link href={`/s/${shelf.id}`}>{shelf.name}</Link>
        </h2>
        <p className="pile-card-meta">
          <span className="pile-type">{typeLabel(shelf.unit)}</span> · Last active {ago(shelf.lastActiveAt)}
        </p>
        <p className="question">{shelf.question}</p>
      </div>
      {top.length > 0 ? (
        <ol className="pile-strip" aria-label={shelf.preview ? `${copy.Many} on ${shelf.name}` : `Top of ${shelf.name}`}>
          {Array.from({ length: PREVIEW_SLOTS }, (_, i) => {
            const e = top[i];
            return e ? (
              <li key={e.key}>
                <EntityCover entity={e} />
                {!shelf.preview && <span className="strip-rank num">{i + 1}</span>}
              </li>
            ) : (
              <li key={`empty-${i}`} className="pile-slot-empty" aria-hidden />
            );
          })}
        </ol>
      ) : (
        <p className="pile-card-empty muted">{shelf.size === 0 ? "No items yet" : "\u00a0"}</p>
      )}
      <p className="pile-card-progress num">
        {shelf.placed} of {shelf.size} ranked{shelf.unplaced ? ` · ${shelf.unplaced} new` : ""}
      </p>
      <div className="pile-card-actions">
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
    </article>
  );
}

function ShelvesSkeleton() {
  return (
    <div className="pile-grid shelves-skeleton" aria-hidden>
      {[0, 1].map((i) => (
        <div key={i} className="sk-card" />
      ))}
    </div>
  );
}
