"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Check, ChevronDown, ExternalLink, Plus, RefreshCw, Search, X } from "lucide-react";
import { useLibrary, reloadLibrary, reloadMedia, useMe, useMediaLibrary, type Me, type ProviderId } from "@/client/library";
import { useShelves } from "@/client/shelves";
import { ApiError, patch as apiPatch } from "@/client/api";
import { hasWatchStatus, isSpecial, mediaTitle, watchStatusesFor, type MediaItem, type MediaUnit, type TvUnit } from "@/domain/media";
import { CLASSIFICATION_LABEL, CLASSIFICATIONS, FORM_LABEL, FORMS, STATUS_LABEL, type Book, type Classification, type Form, type Provenance, type WatchStatus } from "@/domain/types";
import { copyForUnit, WATCH_STATUS_LABEL } from "./copy";
import { Cover } from "./Cover";
import { useSizeClass } from "./adaptive";
import { Dialog, useToast } from "./primitives";
import "./library.css";

// ---------------------------------------------------------------- virtual cover wall

/** Caption height under a cover on a phone: two lines of title and one of detail (`.lb-cap` in library.css). */
const PHONE_CAPTION = 62;

/** A virtualized grid of covers: rows are sized from the container width, only visible rows are mounted. */
export function CoverWall<T>({
  items,
  itemKey,
  renderItem,
  minCell,
  gap = 14,
  caption = 0,
  pad = 0,
  empty,
  className,
  label,
  resetKey,
}: {
  items: T[];
  itemKey: (item: T) => string | number;
  renderItem: (item: T, index: number) => ReactNode;
  /** Smallest cover width in px; the grid picks the column count that fits. */
  minCell: number;
  gap?: number;
  /** Fixed height of the caption under each cover, in px. */
  caption?: number;
  pad?: number;
  empty?: ReactNode;
  className?: string;
  label?: string;
  /** Scrolls back to the top whenever this changes. */
  resetKey?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const inner = Math.max(0, w - pad * 2);
  const cols = Math.max(1, Math.floor((inner + gap) / (minCell + gap)));
  const cell = (inner - gap * (cols - 1)) / cols;
  const rowH = Math.round(cell * 1.5 + caption + gap);
  const rows = Math.ceil(items.length / cols);
  const v = useVirtualizer({ count: w ? rows : 0, getScrollElement: () => ref.current, estimateSize: () => rowH, overscan: 3 });
  useEffect(() => {
    v.measure();
  }, [rowH, v]);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [resetKey]);
  return (
    <div ref={ref} className={`wall ${className ?? ""}`} role="group" aria-label={label} tabIndex={-1}>
      {items.length === 0 ? (
        empty
      ) : (
        <div style={{ height: v.getTotalSize() + pad * 2, position: "relative", width: "100%" }}>
          {v.getVirtualItems().map((r) => (
            <div
              key={r.key}
              className="wall-row"
              style={{ position: "absolute", top: pad, left: pad, width: inner, height: rowH - gap, transform: `translateY(${r.start}px)`, display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, columnGap: gap }}
            >
              {items.slice(r.index * cols, r.index * cols + cols).map((it, i) => (
                <Fragment key={itemKey(it)}>{renderItem(it, r.index * cols + i)}</Fragment>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- helpers

/** The wall's side padding in px: mirrors `--gutter` (16px on phones, clamp(24px, 3vw, 48px) otherwise). */
function useGutter(phone: boolean) {
  const [vw, setVw] = useState(1000);
  useLayoutEffect(() => {
    const on = () => setVw(window.innerWidth);
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return phone ? 16 : Math.round(Math.min(48, Math.max(24, vw * 0.03)));
}

type SortKey = "title" | "author" | "added" | "read" | "rating";
const SORTS: { key: SortKey; label: string; dir: "asc" | "desc" }[] = [
  { key: "title", label: "Title", dir: "asc" },
  { key: "author", label: "Author", dir: "asc" },
  { key: "added", label: "Date added", dir: "desc" },
  { key: "read", label: "Last read", dir: "desc" },
  { key: "rating", label: "Your rating", dir: "desc" },
];

const PROVENANCE: Record<Provenance, string> = {
  hardcover: "From Hardcover",
  tag: "Inferred from a Hardcover tag",
  override: "Your correction",
  unknown: "Not known yet",
};

const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—");

async function setOverrides(bookIds: number[], p: { form?: Form | null; classification?: Classification | null; labels?: string[] | null }) {
  await apiPatch("/api/library", { bookIds, patch: p });
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : "That didn't save. Check your connection and try again.");

// ---------------------------------------------------------------- filter chip

type Opt<K> = { key: K; label: string; count?: number };

function FilterChip<K extends string | number>({ label, options, selected, onChange, search }: { label: string; options: Opt<K>[]; selected: K[]; onChange: (v: K[]) => void; search?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number }>({ top: 0, left: 0, maxHeight: 360 });
  const [q, setQ] = useState("");
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: globalThis.MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    const close = () => setOpen(false);
    // The chip row scrolls sideways on phones: the popover is fixed, so close it rather than leave it detached.
    const row = wrap.current?.closest(".lb-chips") ?? null;
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    row?.addEventListener("scroll", close, { passive: true });
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      row?.removeEventListener("scroll", close);
    };
  }, [open]);
  const toggle = () => {
    if (!open && btn.current) {
      const r = btn.current.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 14;
      const above = r.top - 14;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - 288));
      // Open on the side with more room (below unless it is cramped), bounded to that space.
      if (below < 260 && above > below) setPos({ bottom: window.innerHeight - r.top + 6, left, maxHeight: Math.max(160, above) });
      else setPos({ top: r.bottom + 6, left, maxHeight: Math.max(160, below) });
      setQ("");
    }
    setOpen((o) => !o);
  };
  const shown = q.trim() ? options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase())) : options;
  return (
    <span ref={wrap} className="lb-chipwrap">
      <button ref={btn} type="button" className="lb-chip" data-on={selected.length > 0} aria-expanded={open} aria-haspopup="true" onClick={toggle}>
        {label}
        {selected.length > 0 && <b className="num">{selected.length}</b>}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="lb-pop" style={{ top: pos.top, bottom: pos.bottom, left: pos.left, maxHeight: pos.maxHeight }}>
          {search && (
            <input className="input" autoFocus placeholder={`Find ${label.toLowerCase()}`} aria-label={`Find ${label.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />
          )}
          <div className="lb-pop-list">
            {shown.map((o) => {
              const on = selected.includes(o.key);
              return (
                <label key={String(o.key)} className="lb-opt">
                  <input type="checkbox" checked={on} onChange={() => onChange(on ? selected.filter((k) => k !== o.key) : [...selected, o.key])} />
                  <span className="lb-box" aria-hidden>
                    {on && <Check size={12} />}
                  </span>
                  <span className="lb-opt-label">{o.label}</span>
                  {o.count != null && <em className="num">{o.count}</em>}
                </label>
              );
            })}
            {shown.length === 0 && <p className="faint lb-pop-none">Nothing matches.</p>}
          </div>
          {selected.length > 0 && (
            <button type="button" className="btn small quiet" onClick={() => onChange([])}>
              Clear {label.toLowerCase()}
            </button>
          )}
        </div>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- bulk dialog

type Bulk = "form" | "classification" | "label";

function BulkDialog({ kind, books, onClose, onDone }: { kind: Bulk | null; books: Book[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setValue("");
    setErr(null);
  }, [kind]);
  if (!kind) return null;
  const title = kind === "form" ? "Correct form" : kind === "classification" ? "Fiction or nonfiction" : "Add a label";
  const apply = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (kind === "form") await setOverrides(books.map((b) => b.id), { form: (value || null) as Form | null });
      else if (kind === "classification") await setOverrides(books.map((b) => b.id), { classification: (value || null) as Classification | null });
      else {
        const label = value.trim().slice(0, 40);
        const groups = new Map<string, number[]>();
        for (const b of books) {
          const next = b.labels.some((l) => l.toLowerCase() === label.toLowerCase()) ? b.labels : [...b.labels, label];
          const k = JSON.stringify(next);
          groups.set(k, [...(groups.get(k) ?? []), b.id]);
        }
        for (const [k, ids] of groups) await setOverrides(ids, { labels: JSON.parse(k) as string[] });
      }
      await reloadLibrary();
      toast(`Updated ${books.length} ${books.length === 1 ? "book" : "books"}`);
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const existing = [...new Set(books.flatMap((b) => b.labels))];
  return (
    <Dialog open onClose={onClose} label={title}>
      <h2>{title}</h2>
      <p className="muted" style={{ margin: "4px 0 16px" }}>
        {kind === "label" ? "Labels are yours alone and never change Hardcover." : "Your correction replaces Hardcover's value for these books. It never changes Hardcover."} Applies to {books.length} {books.length === 1 ? "book" : "books"}.
      </p>
      {kind === "form" && (
        <label className="field">
          <span>Form</span>
          <select className="select" value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="">Use Hardcover value</option>
            {FORMS.map((f) => (
              <option key={f} value={f}>
                {FORM_LABEL[f]}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === "classification" && (
        <label className="field">
          <span>Fiction or nonfiction</span>
          <select className="select" value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="">Use Hardcover value</option>
            {CLASSIFICATIONS.map((f) => (
              <option key={f} value={f}>
                {CLASSIFICATION_LABEL[f]}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === "label" && (
        <label className="field">
          <span>Label</span>
          <input className="input" maxLength={40} list="lb-labels" value={value} placeholder="e.g. book club" onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && value.trim() && !busy && void apply()} />
          <datalist id="lb-labels">
            {existing.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </label>
      )}
      {err && (
        <p className="lb-err" role="alert">
          {err}
        </p>
      )}
      <div className="dialog-actions">
        <button className="btn quiet" onClick={onClose}>
          Cancel
        </button>
        <button className="btn brass" disabled={busy || (kind === "label" && !value.trim())} onClick={() => void apply()}>
          {busy ? "Applying…" : "Apply"}
        </button>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- detail dialog

function Provenance({ title, value, source, options, onPick, onReset, busy }: { title: string; value: string; source: Provenance; options: { value: string; label: string }[]; onPick: (v: string) => void; onReset: () => void; busy: boolean }) {
  return (
    <div className="lb-prov">
      <label className="field">
        <span>{title}</span>
        <select className="select" value={value} disabled={busy} onChange={(e) => onPick(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <p className="lb-source" data-source={source}>
        {PROVENANCE[source]}
        {source === "override" && (
          <>
            {" · "}
            <button type="button" className="lb-link" disabled={busy} onClick={onReset}>
              Use Hardcover value
            </button>
          </>
        )}
      </p>
    </div>
  );
}

function Detail({ book, onClose }: { book: Book; onClose: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState("");
  const run = async (p: Parameters<typeof setOverrides>[1]) => {
    setBusy(true);
    try {
      await setOverrides([book.id], p);
      await reloadLibrary();
    } catch (e) {
      toast(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const addLabel = () => {
    const l = label.trim().slice(0, 40);
    if (!l || book.labels.some((x) => x.toLowerCase() === l.toLowerCase())) return setLabel("");
    setLabel("");
    void run({ labels: [...book.labels, l] });
  };
  return (
    <Dialog open onClose={onClose} label={book.title} wide>
      <div className="lb-detail">
        <div className="lb-detail-art">
          <Cover image={book.image} title={book.title} author={book.authors[0]} width="100%" eager />
        </div>
        <div className="lb-detail-body">
          <div className="eyebrow">{STATUS_LABEL[book.status] ?? "In your library"}{book.removed ? " · Removed from Hardcover" : ""}</div>
          <h2>{book.title}</h2>
          <p className="lb-by">{book.authors.join(", ") || "Unknown author"}</p>
          <dl className="lb-facts">
            {book.series.length > 0 && (
              <div>
                <dt>Series</dt>
                <dd>{book.series.map((s) => `${s.name}${s.position != null ? ` #${s.position}` : ""}`).join(" · ")}</dd>
              </div>
            )}
            <div>
              <dt>Pages</dt>
              <dd className="num">{book.pages ?? "—"}</dd>
            </div>
            <div>
              <dt>Released</dt>
              <dd className="num">{book.releaseYear ?? "—"}</dd>
            </div>
            <div>
              <dt>Your rating</dt>
              <dd className="num">{book.rating != null ? `★ ${book.rating}` : "—"}</dd>
            </div>
            <div>
              <dt>Last read</dt>
              <dd>{date(book.lastRead)}</dd>
            </div>
            <div>
              <dt>Added</dt>
              <dd>{date(book.dateAdded)}</dd>
            </div>
          </dl>
          {(book.genres.length > 0 || book.tags.length > 0) && (
            <div className="lb-tags">
              {book.genres.map((g) => (
                <span key={`g${g}`} className="lb-tag">
                  {g}
                </span>
              ))}
              {book.tags.slice(0, 12).map((g) => (
                <span key={`t${g}`} className="lb-tag dim">
                  {g}
                </span>
              ))}
            </div>
          )}
          <div className="lb-corrections">
            <Provenance
              title="Form"
              value={book.form}
              source={book.formSource}
              busy={busy}
              options={FORMS.map((f) => ({ value: f, label: FORM_LABEL[f] }))}
              onPick={(v) => void run({ form: v as Form })}
              onReset={() => void run({ form: null })}
            />
            <Provenance
              title="Fiction or nonfiction"
              value={book.classification}
              source={book.classificationSource}
              busy={busy}
              options={CLASSIFICATIONS.map((f) => ({ value: f, label: CLASSIFICATION_LABEL[f] }))}
              onPick={(v) => void run({ classification: v as Classification })}
              onReset={() => void run({ classification: null })}
            />
          </div>
          <div className="lb-labels">
            <span className="lb-labels-title">Labels</span>
            <div className="lb-tags">
              {book.labels.map((l) => (
                <span key={l} className="lb-tag own">
                  {l}
                  <button type="button" aria-label={`Remove label ${l}`} disabled={busy} onClick={() => void run({ labels: book.labels.length > 1 ? book.labels.filter((x) => x !== l) : null })}>
                    <X size={12} />
                  </button>
                </span>
              ))}
              <input
                className="lb-label-input"
                aria-label="Add a label"
                placeholder={book.labels.length ? "Add another" : "Add a label"}
                maxLength={40}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addLabel())}
                onBlur={addLabel}
              />
            </div>
          </div>
          <div className="dialog-actions" style={{ justifyContent: "space-between", alignItems: "center" }}>
            {book.slug ? (
              <a className="btn quiet small" href={`https://hardcover.app/books/${book.slug}`} target="_blank" rel="noopener noreferrer">
                View on Hardcover <ExternalLink size={14} />
              </a>
            ) : (
              <span />
            )}
            <button className="btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- library

type Collection = "books" | "movies" | "tv" | "imports";
const COLLECTION_LABEL: Record<Collection, string> = { books: "Books", movies: "Movies", tv: "TV", imports: "Imports" };
const TV_UNITS_SHOWN: { value: TvUnit; label: string }[] = [
  { value: "show", label: "Shows" },
  { value: "season", label: "Seasons" },
  { value: "episode", label: "Episodes" },
];

/** Collections this account has: Books once Hardcover was linked, Movies and TV once Trakt was, Imports once a file was imported. */
function collectionsFor(me: Me | null, bookCount: number, imports: number): Collection[] {
  const c = me?.connections;
  const out: Collection[] = [];
  // Until the account is known, it's a book reader (every account before SwipeSort).
  if (!c || c.hardcover?.state !== "none" || bookCount > 0) out.push("books");
  if (c?.trakt && c.trakt.state !== "none") out.push("movies", "tv");
  if (imports > 0) out.push("imports");
  return out;
}

type ServiceLink = { provider: ProviderId; label: string; href: string; kind: "connect" | "reconnect" | "setup" };

/**
 * Links to a service's row on Account: Reconnect one that was lost or disconnected, and Connect the other
 * service of a Hardcover-only or Trakt-only account ("setup" when this server hasn't configured it).
 */
export function serviceLinks(me: Me | null): ServiceLink[] {
  const c = me?.connections;
  if (!c?.hardcover || !c.trakt) return [];
  const out: ServiceLink[] = [];
  for (const [p, other] of [
    ["hardcover", "trakt"],
    ["trakt", "hardcover"],
  ] as const) {
    const name = p === "hardcover" ? "Hardcover" : "Trakt";
    const href = `/account#connection-${p}`;
    const lost = c[p].state === "reconnect" || c[p].state === "disconnected";
    const missing = c[p].state === "none" && c[other].state !== "none";
    if (!lost && !missing) continue;
    if (!c[p].available) out.push({ provider: p, label: `${name} setup`, href, kind: "setup" });
    else out.push({ provider: p, label: `${lost ? "Reconnect" : "Connect"} ${name}`, href, kind: lost ? "reconnect" : "connect" });
  }
  return out;
}

function ServiceLinks({ links }: { links: ServiceLink[] }) {
  return (
    <div className="lb-connect" role="group" aria-label="Services">
      {links.map((l) => (
        <Link key={l.provider} href={l.href}>
          {l.kind === "connect" ? <Plus size={14} aria-hidden /> : l.kind === "reconnect" ? <RefreshCw size={14} aria-hidden /> : null}
          {l.label}
        </Link>
      ))}
    </div>
  );
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="lb-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** One library page for every connected collection: Books, Movies, TV (Shows, Seasons, Episodes) and Imports. */
export function Library() {
  const me = useMe();
  const books = useLibrary();
  const { shelves } = useShelves();
  const imports = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of shelves ?? []) if (s.unit === "item" && s.importId && !seen.has(s.importId)) seen.set(s.importId, s.name);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [shelves]);
  const bookCount = books.books.length;
  const available = collectionsFor(me, bookCount, imports.length);
  const [picked, setPicked] = useState<Collection | null>(null);
  const [tvUnit, setTvUnit] = useState<TvUnit>("show");
  const [importPick, setImportPick] = useState<string | null>(null);
  const current = picked && available.includes(picked) ? picked : (available[0] ?? null);
  const importId = importPick && imports.some((i) => i.id === importPick) ? importPick : (imports[0]?.id ?? null);

  const links = serviceLinks(me);
  const switcher =
    available.length > 1 || current === "tv" || (current === "imports" && imports.length > 1) || links.length > 0 ? (
      <div className="lb-switch">
        {available.length > 1 && <Seg<Collection> label="Collection" value={current!} options={available.map((c) => ({ value: c, label: COLLECTION_LABEL[c] }))} onChange={setPicked} />}
        {current === "tv" && <Seg<TvUnit> label="TV unit" value={tvUnit} options={TV_UNITS_SHOWN} onChange={setTvUnit} />}
        {current === "imports" && imports.length > 1 && (
          <label className="lb-sort">
            <span className="sr-only">Imported file</span>
            <select className="select" value={importId ?? ""} onChange={(e) => setImportPick(e.target.value)}>
              {imports.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {links.length > 0 && <ServiceLinks links={links} />}
      </div>
    ) : null;

  if (!current) {
    // Nothing connected and nothing imported (once the account and its piles are known).
    if (!me || !shelves) return <div className="page lb-page" aria-busy />;
    return (
      <div className="page lb-page">
        <header className="lb-head">
          <div className="page-head lb-title">
            <h1>Library</h1>
          </div>
        </header>
        <div className="lb-empty">
          <h2>Nothing here yet</h2>
          <p className="muted">Import a spreadsheet of anything you want to rank, or connect Hardcover for books and Trakt for movies and TV.</p>
          <div className="lb-empty-actions">
            <Link className="btn primary" href="/new?type=item">
              Import file
            </Link>
            <Link className="btn" href="/account#connections">
              Connect a service
            </Link>
          </div>
        </div>
      </div>
    );
  }
  if (current === "books") return <BookLibrary switcher={switcher} />;
  const unit: MediaUnit = current === "movies" ? "movie" : current === "tv" ? tvUnit : "item";
  return <MediaLibrary key={`${unit}|${current === "imports" ? importId : ""}`} unit={unit} importId={current === "imports" ? importId : null} switcher={switcher} />;
}

function BookLibrary({ switcher }: { switcher: ReactNode }) {
  const { books: all, loaded, error } = useLibrary();
  const books: Book[] = all;
  const router = useRouter();
  const phone = useSizeClass() === "compact";
  const gutter = useGutter(phone);
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q);
  const [sort, setSort] = useState<SortKey>("title");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [status, setStatus] = useState<number[]>([]);
  const [forms, setForms] = useState<string[]>([]);
  const [classes, setClasses] = useState<string[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [unknownForm, setUnknownForm] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [detailId, setDetailId] = useState<number | null>(null);
  const [bulk, setBulk] = useState<Bulk | null>(null);
  const last = useRef<number | null>(null);
  const closeDetail = useCallback(() => setDetailId(null), []);
  const closeBulk = useCallback(() => setBulk(null), []);
  const bulkDone = useCallback(() => {
    setBulk(null);
    setSelected(new Set());
  }, []);

  const genreOpts = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of books) if (!b.removed) for (const g of b.genres) m.set(g, (m.get(g) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => ({ key: k, label: k, count: n }));
  }, [books]);
  const removedCount = useMemo(() => books.filter((b) => b.removed).length, [books]);

  const view = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    const out = books.filter((b) => {
      if (b.removed && !showRemoved) return false;
      if (status.length && !status.includes(b.status)) return false;
      if (forms.length && !forms.includes(b.form)) return false;
      if (classes.length && !classes.includes(b.classification)) return false;
      if (genres.length && !genres.some((g) => b.genres.includes(g))) return false;
      if (unknownForm && b.form !== "unknown") return false;
      if (needle && !b.title.toLowerCase().includes(needle) && !b.authors.some((a) => a.toLowerCase().includes(needle))) return false;
      return true;
    });
    const key = (b: Book): string | number | null => (sort === "title" ? b.title : sort === "author" ? b.authors[0] ?? null : sort === "added" ? b.dateAdded : sort === "read" ? b.lastRead : b.rating);
    out.sort((a, b) => {
      const x = key(a);
      const y = key(b);
      if (x == null && y == null) return a.title.localeCompare(b.title);
      if (x == null) return 1;
      if (y == null) return -1;
      const c = typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y));
      return (dir === "asc" ? c : -c) || a.title.localeCompare(b.title);
    });
    return out;
  }, [books, dq, status, forms, classes, genres, unknownForm, showRemoved, sort, dir]);

  const byId = useMemo(() => new Map(books.map((b) => [b.id, b])), [books]);
  const detail = detailId != null ? byId.get(detailId) ?? null : null;
  const chosen = useMemo(() => [...selected].map((id) => byId.get(id)).filter((b): b is Book => !!b), [selected, byId]);

  const filterKey = JSON.stringify([dq, sort, dir, status, forms, classes, genres, unknownForm, showRemoved]);
  const toggle = useCallback((id: number) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id))), []);
  const onOpen = (b: Book, idx: number, e: MouseEvent) => {
    if (e.shiftKey && last.current != null && selected.size > 0) {
      const [lo, hi] = [Math.min(last.current, idx), Math.max(last.current, idx)];
      setSelected((s) => new Set([...s, ...view.slice(lo, hi + 1).map((x) => x.id)]));
    } else if (e.shiftKey || selected.size > 0) toggle(b.id);
    else setDetailId(b.id);
    last.current = idx;
  };
  const makeShelf = () => {
    sessionStorage.setItem("bs_new_include", JSON.stringify(chosen.map((b) => b.id)));
    router.push("/new?template=blank&include=1");
  };
  const filtered = status.length + forms.length + classes.length + genres.length > 0 || unknownForm || showRemoved || dq.trim() !== "";
  const clearFilters = () => (setStatus([]), setForms([]), setClasses([]), setGenres([]), setUnknownForm(false), setShowRemoved(false), setQ(""));
  const total = books.filter((b) => !b.removed).length;

  return (
    <div className="page lb-page">
      <header className="lb-head">
        <div className="page-head lb-title">
          <div>
            <h1>Library</h1>
            <p className="count num">{loaded ? `${view.length === total ? total.toLocaleString() : `${view.length.toLocaleString()} of ${total.toLocaleString()}`} ${total === 1 && view.length === total ? "book" : "books"}` : "\u00a0"}</p>
          </div>
          <div className="lb-tools">
            <label className="search">
              <Search size={16} />
              <input className="input" placeholder="Title or author" aria-label="Search your library" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <label className="lb-sort">
              <span className="sr-only">Sort by</span>
              <select className="select" value={sort} onChange={(e) => (setSort(e.target.value as SortKey), setDir(SORTS.find((s) => s.key === e.target.value)!.dir))}>
                {SORTS.map((s) => (
                  <option key={s.key} value={s.key}>
                    Sort: {s.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn icon" aria-label={dir === "asc" ? "Ascending, switch to descending" : "Descending, switch to ascending"} onClick={() => setDir((d) => (d === "asc" ? "desc" : "asc"))}>
              {dir === "asc" ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
            </button>
          </div>
        </div>
        {switcher}
        <div className="lb-chips" role="group" aria-label="Filters">
          <FilterChip label="Status" selected={status} onChange={setStatus} options={Object.entries(STATUS_LABEL).map(([k, v]) => ({ key: Number(k), label: v, count: books.filter((b) => !b.removed && b.status === Number(k)).length }))} />
          <FilterChip label="Form" selected={forms} onChange={setForms} options={FORMS.map((f) => ({ key: f as string, label: FORM_LABEL[f], count: books.filter((b) => !b.removed && b.form === f).length }))} />
          <FilterChip label="Fiction / Nonfiction" selected={classes} onChange={setClasses} options={CLASSIFICATIONS.map((f) => ({ key: f as string, label: CLASSIFICATION_LABEL[f], count: books.filter((b) => !b.removed && b.classification === f).length }))} />
          <FilterChip label="Genre" selected={genres} onChange={setGenres} options={genreOpts} search />
          <button type="button" className="lb-chip" data-on={unknownForm} aria-pressed={unknownForm} onClick={() => setUnknownForm((v) => !v)}>
            Unknown form
          </button>
          {removedCount > 0 && (
            <button type="button" className="lb-chip" data-on={showRemoved} aria-pressed={showRemoved} onClick={() => setShowRemoved((v) => !v)}>
              Removed from Hardcover <b className="num">{removedCount}</b>
            </button>
          )}
          {filtered && (
            <button type="button" className="lb-chip clear" onClick={clearFilters}>
              Clear all
            </button>
          )}
        </div>
      </header>

      {!loaded ? (
        <div className="lb-empty">
          {error ? (
            <>
              <h2>Your library didn&apos;t load</h2>
              <p className="muted">{error}</p>
              <button className="btn" onClick={() => void reloadLibrary()}>
                Try again
              </button>
            </>
          ) : (
            <p className="lb-importing" role="status">
              <RefreshCw size={16} className="spin" aria-hidden /> Importing books from Hardcover…
            </p>
          )}
        </div>
      ) : (
        <CoverWall
          className="lb-wall"
          label="Your books"
          items={view}
          itemKey={(b) => b.id}
          minCell={phone ? 100 : 140}
          gap={phone ? 12 : 20}
          pad={gutter}
          caption={phone ? PHONE_CAPTION : 48}
          resetKey={filterKey}
          empty={
            <div className="lb-empty">
              <h2>{books.length === 0 ? "No books yet" : "Nothing matches"}</h2>
              <p className="muted">{books.length === 0 ? "Add books on Hardcover and they appear here after the next sync." : "Try a broader search or clear a filter."}</p>
              {filtered && (
                <button className="btn" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
            </div>
          }
          renderItem={(b, i) => {
            const on = selected.has(b.id);
            return (
              <div className="lb-cell" data-selected={on} data-removed={b.removed}>
                <button type="button" className="lb-open" aria-label={`${b.title}${b.authors[0] ? ` by ${b.authors[0]}` : ""}${on ? ", selected" : ""}`} onClick={(e) => onOpen(b, i, e)}>
                  <Cover image={b.image} title={b.title} author={b.authors[0]} width="100%" />
                </button>
                <button type="button" className="lb-check" aria-pressed={on} aria-label={`Select ${b.title}`} onClick={() => (toggle(b.id), (last.current = i))}>
                  <span aria-hidden>{on && <Check size={14} strokeWidth={3} />}</span>
                </button>
                <div className="lb-cap">
                  <b>{b.title}</b>
                  <i>{b.removed ? "Removed from Hardcover" : b.authors[0] ?? "Unknown author"}</i>
                </div>
              </div>
            );
          }}
        />
      )}

      {selected.size > 0 && (
        <div className="lb-selbar" role="region" aria-label="Selection">
          <div className="lb-selcount">
            <b className="num">{selected.size}</b> selected
            <button type="button" className="btn small quiet" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </div>
          <div className="lb-selactions">
            <button className="btn brass" onClick={makeShelf}>
              <Plus size={16} /> Make pile
            </button>
            <button className="btn" onClick={() => setBulk("form")}>
              Correct form…
            </button>
            <button className="btn" onClick={() => setBulk("classification")}>
              Fiction/Nonfiction…
            </button>
            <button className="btn" onClick={() => setBulk("label")}>
              Add label…
            </button>
          </div>
        </div>
      )}

      {detail && <Detail book={detail} onClose={closeDetail} />}
      <BulkDialog
        kind={bulk}
        books={chosen}
        onClose={closeBulk}
        onDone={bulkDone}
      />
    </div>
  );
}

// ---------------------------------------------------------------- movies, TV and imported items

type MediaSort = "title" | "year" | "watched" | "plays" | "rating" | "file";
const MEDIA_SORTS: { key: MediaSort; label: string; dir: "asc" | "desc" }[] = [
  { key: "title", label: "Title", dir: "asc" },
  { key: "year", label: "Year", dir: "desc" },
  { key: "watched", label: "Last watched", dir: "desc" },
  { key: "plays", label: "Times watched", dir: "desc" },
  { key: "rating", label: "Your rating", dir: "desc" },
];
const FILE_SORTS: { key: MediaSort; label: string; dir: "asc" | "desc" }[] = [
  { key: "file", label: "File order", dir: "asc" },
  { key: "title", label: "Title", dir: "asc" },
];

const SOURCE_LABEL: Record<MediaItem["source"], string> = { trakt: "From Trakt", import: "From your file" };

/** The line under a title: the file's subtitle, or the year and (for seasons and episodes) nothing more. */
const mediaLine = (m: MediaItem) => m.subtitle[0] ?? (m.releaseYear != null ? String(m.releaseYear) : "");

function MediaDetail({ item, onClose }: { item: MediaItem; onClose: () => void }) {
  const title = mediaTitle(item);
  const screen = item.unit !== "item";
  const known = item.airedRegular != null && item.watchedRegular != null && item.airedRegular > 0;
  return (
    <Dialog open onClose={onClose} label={title} wide>
      <div className="lb-detail">
        <div className="lb-detail-art">
          <Cover image={item.image} title={title} author={mediaLine(item)} width="100%" eager />
        </div>
        <div className="lb-detail-body">
          <div className="eyebrow">
            {SOURCE_LABEL[item.source]}
            {item.removed ? (item.source === "trakt" ? " · No longer on Trakt" : " · Removed") : ""}
          </div>
          <h2>{title}</h2>
          {item.subtitle.length > 0 && <p className="lb-by">{item.subtitle.join(" · ")}</p>}
          {screen && (
            <dl className="lb-facts">
              {item.show && item.unit !== "show" && (
                <div>
                  <dt>Show</dt>
                  <dd>{item.show.name}</dd>
                </div>
              )}
              {item.seasonNumber != null && (
                <div>
                  <dt>Season</dt>
                  <dd className="num">{item.seasonNumber === 0 ? "Specials" : item.seasonNumber}</dd>
                </div>
              )}
              {item.episodeNumber != null && (
                <div>
                  <dt>Episode</dt>
                  <dd className="num">{item.episodeNumber}</dd>
                </div>
              )}
              <div>
                <dt>Released</dt>
                <dd className="num">{item.releaseYear ?? "—"}</dd>
              </div>
              <div>
                <dt>Times watched</dt>
                <dd className="num">{item.plays}</dd>
              </div>
              <div>
                <dt>First watched</dt>
                <dd>{date(item.firstWatched)}</dd>
              </div>
              <div>
                <dt>Last watched</dt>
                <dd>{date(item.lastWatched)}</dd>
              </div>
              <div>
                <dt>Your rating</dt>
                <dd className="num">{item.rating != null && item.rating > 0 ? `${item.rating} / ${item.ratingMax}` : "—"}</dd>
              </div>
              <div>
                <dt>Watchlist</dt>
                <dd>{item.watchlisted ? (item.watchlistedAt ? `Since ${date(item.watchlistedAt)}` : "On your watchlist") : "—"}</dd>
              </div>
              {(item.unit === "show" || item.unit === "season") && !isSpecial(item) && (
                <div>
                  <dt>Aired episodes watched</dt>
                  <dd className="num">{known ? `${item.watchedRegular} of ${item.airedRegular}` : "Not known"}</dd>
                </div>
              )}
            </dl>
          )}
          {screen && item.genres.length > 0 && (
            <div className="lb-tags">
              {item.genres.map((g) => (
                <span key={g} className="lb-tag">
                  {g}
                </span>
              ))}
            </div>
          )}
          <div className="dialog-actions">
            <button className="btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function MediaLibrary({ unit, importId, switcher }: { unit: MediaUnit; importId: string | null; switcher: ReactNode }) {
  const { items, loaded, error } = useMediaLibrary(unit, importId);
  const copy = copyForUnit(unit);
  const screen = unit !== "item";
  const sorts = screen ? MEDIA_SORTS : FILE_SORTS;
  const router = useRouter();
  const phone = useSizeClass() === "compact";
  const gutter = useGutter(phone);
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q);
  const [sort, setSort] = useState<MediaSort>(sorts[0].key);
  const [dir, setDir] = useState<"asc" | "desc">(sorts[0].dir);
  const [statuses, setStatuses] = useState<WatchStatus[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [showRemoved, setShowRemoved] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [detailId, setDetailId] = useState<number | null>(null);
  const last = useRef<number | null>(null);
  const closeDetail = useCallback(() => setDetailId(null), []);

  const live = useMemo(() => items.filter((m) => !m.removed), [items]);
  const genreOpts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of live) for (const g of it.genres) m.set(g, (m.get(g) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => ({ key: k, label: k, count: n }));
  }, [live]);
  const statusOpts = useMemo(() => watchStatusesFor(unit).map((s) => ({ key: s, label: WATCH_STATUS_LABEL[s], count: live.filter((m) => hasWatchStatus(m, s)).length })), [unit, live]);
  const removedCount = items.length - live.length;

  const view = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    const out = items.filter((m) => {
      if (m.removed && !showRemoved) return false;
      if (statuses.length && !statuses.some((s) => hasWatchStatus(m, s))) return false;
      if (genres.length && !genres.some((g) => m.genres.includes(g))) return false;
      if (needle && !mediaTitle(m).toLowerCase().includes(needle) && !m.subtitle.some((x) => x.toLowerCase().includes(needle))) return false;
      return true;
    });
    const key = (m: MediaItem): string | number | null =>
      sort === "title" ? mediaTitle(m) : sort === "year" ? m.releaseYear : sort === "watched" ? m.lastWatched : sort === "plays" ? m.plays : sort === "rating" ? m.rating : m.id;
    out.sort((a, b) => {
      const x = key(a);
      const y = key(b);
      if (x == null && y == null) return mediaTitle(a).localeCompare(mediaTitle(b));
      if (x == null) return 1;
      if (y == null) return -1;
      const c = typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y));
      return (dir === "asc" ? c : -c) || mediaTitle(a).localeCompare(mediaTitle(b));
    });
    return out;
  }, [items, dq, statuses, genres, showRemoved, sort, dir]);

  const byId = useMemo(() => new Map(items.map((m) => [m.id, m])), [items]);
  const detail = detailId != null ? (byId.get(detailId) ?? null) : null;
  const filterKey = JSON.stringify([dq, sort, dir, statuses, genres, showRemoved]);
  const toggle = useCallback((id: number) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id))), []);
  const onOpen = (m: MediaItem, idx: number, e: MouseEvent) => {
    if (e.shiftKey && last.current != null && selected.size > 0) {
      const [lo, hi] = [Math.min(last.current, idx), Math.max(last.current, idx)];
      setSelected((s) => new Set([...s, ...view.slice(lo, hi + 1).map((x) => x.id)]));
    } else if (e.shiftKey || selected.size > 0) toggle(m.id);
    else setDetailId(m.id);
    last.current = idx;
  };
  const makeShelf = () => {
    sessionStorage.setItem("bs_new_include", JSON.stringify([...selected].filter((id) => byId.has(id))));
    router.push(`/new?type=${unit}&include=1${unit === "item" && importId ? `&import=${importId}` : ""}`);
  };
  const filtered = statuses.length + genres.length > 0 || showRemoved || dq.trim() !== "";
  const clearFilters = () => (setStatuses([]), setGenres([]), setShowRemoved(false), setQ(""));
  const total = live.length;
  const source = unit === "item" ? "your file" : "Trakt";

  return (
    <div className="page lb-page">
      <header className="lb-head">
        <div className="page-head lb-title">
          <div>
            <h1>Library</h1>
            <p className="count num">{loaded ? `${view.length === total ? total.toLocaleString() : `${view.length.toLocaleString()} of ${total.toLocaleString()}`} ${copy.noun(view.length === total ? total : 2)}` : "\u00a0"}</p>
          </div>
          <div className="lb-tools">
            <label className="search">
              <Search size={16} />
              <input className="input" placeholder="Title" aria-label="Search your library" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <label className="lb-sort">
              <span className="sr-only">Sort by</span>
              <select className="select" value={sort} onChange={(e) => (setSort(e.target.value as MediaSort), setDir(sorts.find((s) => s.key === e.target.value)!.dir))}>
                {sorts.map((s) => (
                  <option key={s.key} value={s.key}>
                    Sort: {s.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn icon" aria-label={dir === "asc" ? "Ascending, switch to descending" : "Descending, switch to ascending"} onClick={() => setDir((d) => (d === "asc" ? "desc" : "asc"))}>
              {dir === "asc" ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
            </button>
          </div>
        </div>
        {switcher}
        {screen && (
          <div className="lb-chips" role="group" aria-label="Filters">
            <FilterChip<WatchStatus> label="Watch status" selected={statuses} onChange={setStatuses} options={statusOpts} />
            {genreOpts.length > 0 && <FilterChip label="Genre" selected={genres} onChange={setGenres} options={genreOpts} search />}
            {removedCount > 0 && (
              <button type="button" className="lb-chip" data-on={showRemoved} aria-pressed={showRemoved} onClick={() => setShowRemoved((v) => !v)}>
                No longer on Trakt <b className="num">{removedCount}</b>
              </button>
            )}
            {filtered && (
              <button type="button" className="lb-chip clear" onClick={clearFilters}>
                Clear all
              </button>
            )}
          </div>
        )}
      </header>

      {!loaded ? (
        <div className="lb-empty">
          {error ? (
            <>
              <h2>Your library didn&apos;t load</h2>
              <p className="muted">{error}</p>
              <button className="btn" onClick={() => void reloadMedia(unit, importId)}>
                Try again
              </button>
            </>
          ) : (
            <p className="lb-importing" role="status">
              <RefreshCw size={16} className="spin" aria-hidden /> Loading your {copy.plural}…
            </p>
          )}
        </div>
      ) : (
        <CoverWall
          className="lb-wall"
          label={`Your ${copy.plural}`}
          items={view}
          itemKey={(m) => m.id}
          minCell={phone ? 100 : 140}
          gap={phone ? 12 : 20}
          pad={gutter}
          caption={phone ? PHONE_CAPTION : 48}
          resetKey={filterKey}
          empty={
            <div className="lb-empty">
              <h2>{items.length === 0 ? `No ${copy.plural} yet` : "Nothing matches"}</h2>
              <p className="muted">{items.length === 0 ? `Your ${copy.plural} from ${source} appear here once they arrive.` : "Try a broader search or clear a filter."}</p>
              {filtered && (
                <button className="btn" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
            </div>
          }
          renderItem={(m, i) => {
            const on = selected.has(m.id);
            const title = mediaTitle(m);
            const line = mediaLine(m);
            return (
              <div className="lb-cell" data-selected={on} data-removed={m.removed}>
                <button type="button" className="lb-open" aria-label={`${title}${line ? `, ${line}` : ""}${on ? ", selected" : ""}`} onClick={(e) => onOpen(m, i, e)}>
                  <Cover image={m.image} title={title} author={line} width="100%" />
                </button>
                <button type="button" className="lb-check" aria-pressed={on} aria-label={`Select ${title}`} onClick={() => (toggle(m.id), (last.current = i))}>
                  <span aria-hidden>{on && <Check size={14} strokeWidth={3} />}</span>
                </button>
                <div className="lb-cap">
                  <b>{title}</b>
                  <i>{m.removed ? (m.source === "trakt" ? "No longer on Trakt" : "Removed") : line || (screen ? (m.plays ? `Watched ${m.plays}×` : m.watchlisted ? "On your watchlist" : "\u00a0") : "\u00a0")}</i>
                </div>
              </div>
            );
          }}
        />
      )}

      {selected.size > 0 && (
        <div className="lb-selbar" role="region" aria-label="Selection">
          <div className="lb-selcount">
            <b className="num">{selected.size}</b> selected
            <button type="button" className="btn small quiet" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </div>
          <div className="lb-selactions">
            <button className="btn brass" onClick={makeShelf}>
              <Plus size={16} /> Make pile
            </button>
          </div>
        </div>
      )}

      {detail && <MediaDetail item={detail} onClose={closeDetail} />}
    </div>
  );
}
