"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Check, ChevronDown, ExternalLink, Plus, RefreshCw, Search, X } from "lucide-react";
import { useLibrary, reloadLibrary, reloadMedia, useMe, useMediaLibrary, type Me } from "@/client/library";
import { collectionOptions, queryBooks, queryMedia, groupLabelUpdates, selectionDraft, SORTS, mediaSorts, type SortKey, type MediaSort } from "@/client/libraryQuery";
import { useShelves } from "@/client/shelves";
import { ApiError, patch as apiPatch } from "@/client/api";
import { hasWatchStatus, isMediaUnit, isSpecial, mediaTitle, watchStatusesFor, type MediaItem, type MediaUnit } from "@/domain/media";
import { CLASSIFICATION_LABEL, CLASSIFICATIONS, FORM_LABEL, FORMS, STATUS_LABEL, type Book, type Classification, type Form, type Provenance, type WatchStatus } from "@/domain/types";
import { collectionLabel, collectionUnits, CONNECTION_IDS, PROVIDER_IDS, sourceOf, sourceSpec, unitSpec, type Collection, type ConnectionId, type Unit } from "@/domain/registry";
import { ItemLink } from "./Attribution";
import { UnitCredit } from "./UnitCredit";
import { copyForUnit, goneFrom, WATCH_STATUS_LABEL } from "./copy";
import { Cover } from "./Cover";
import { useSizeClass } from "./adaptive";
import { Dialog, Sheet, useToast } from "./primitives";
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

/** Set inside the Filters sheet, where each filter lists its options in place instead of behind a chip. */
const InSheet = createContext(false);

function FilterChip<K extends string | number>({ label, options, selected, onChange, search }: { label: string; options: Opt<K>[]; selected: K[]; onChange: (v: K[]) => void; search?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number }>({ top: 0, left: 0, maxHeight: 360 });
  const [q, setQ] = useState("");
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const inline = useContext(InSheet);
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
    // The chip row scrolls sideways when it overflows: the popover is fixed, so close it rather than leave it detached.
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
  const list = (
    <>
      {search && (
        <input className="input" autoFocus={!inline} placeholder={`Find ${label.toLowerCase()}`} aria-label={`Find ${label.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />
      )}
      <div className="lb-pop-list">
        {shown.map((o) => (
          <Option key={String(o.key)} on={selected.includes(o.key)} label={o.label} count={o.count} onToggle={() => onChange(selected.includes(o.key) ? selected.filter((k) => k !== o.key) : [...selected, o.key])} />
        ))}
        {shown.length === 0 && <p className="faint lb-pop-none">Nothing matches.</p>}
      </div>
    </>
  );
  if (inline)
    return (
      <fieldset className="lb-group">
        <legend>{label}</legend>
        {list}
      </fieldset>
    );
  return (
    <span ref={wrap} className="lb-chipwrap">
      <button ref={btn} type="button" className="lb-chip" data-on={selected.length > 0} aria-expanded={open} aria-haspopup="true" onClick={toggle}>
        {label}
        {selected.length > 0 && <b className="num">{selected.length}</b>}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="lb-pop" style={{ top: pos.top, bottom: pos.bottom, left: pos.left, maxHeight: pos.maxHeight }}>
          {list}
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

function Option({ on, label, count, onToggle }: { on: boolean; label: string; count?: number; onToggle: () => void }) {
  return (
    <label className="lb-opt">
      <input type="checkbox" checked={on} onChange={onToggle} />
      <span className="lb-box" aria-hidden>
        {on && <Check size={12} />}
      </span>
      <span className="lb-opt-label">{label}</span>
      {count != null && <em className="num">{count}</em>}
    </label>
  );
}

/** A yes-or-no filter: a chip that stays pressed, or a checkbox in the Filters sheet. */
function FilterToggle({ label, count, on, onChange }: { label: string; count?: number; on: boolean; onChange: (v: boolean) => void }) {
  if (useContext(InSheet)) return <Option on={on} label={label} count={count} onToggle={() => onChange(!on)} />;
  return (
    <button type="button" className="lb-chip" data-on={on} aria-pressed={on} onClick={() => onChange(!on)}>
      {label}
      {count != null && <b className="num">{count}</b>}
    </button>
  );
}

/**
 * A library's filters: a row of chips from medium up. On compact, one button that counts what is on
 * and opens them all in a sheet. `filtered` also covers the search box, which `onClear` empties too.
 */
function Filters({ active, filtered, onClear, children }: { active: number; filtered: boolean; onClear: () => void; children: ReactNode }) {
  const compact = useSizeClass() === "compact";
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!compact) setOpen(false);
  }, [compact]);
  if (!compact)
    return (
      <div className="lb-chips" role="group" aria-label="Filters">
        {children}
        {filtered && (
          <button type="button" className="lb-chip clear" onClick={onClear}>
            Clear all
          </button>
        )}
      </div>
    );
  return (
    <div className="lb-filterbar">
      <button type="button" className="lb-chip" data-on={active > 0} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        {active > 0 ? `Filters (${active})` : "Filters"}
      </button>
      <Sheet open={open} onClose={close} label="Filters">
        <h2>Filters</h2>
        <div className="lb-filters">
          <InSheet.Provider value={true}>{children}</InSheet.Provider>
        </div>
        <div className="dialog-actions">
          {active > 0 && (
            <button type="button" className="btn quiet" onClick={onClear}>
              Clear all
            </button>
          )}
          <button type="button" className="btn primary" onClick={close}>
            Done
          </button>
        </div>
      </Sheet>
    </div>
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
        const groups = groupLabelUpdates(books, label);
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

type ServiceLink = { provider: ConnectionId; label: string; href: string; kind: "connect" | "reconnect" | "setup" };

/**
 * Links to a service's row on Account: Reconnect one that was lost or disconnected, and Connect the ones
 * an account with some other service doesn't have ("setup" when this server hasn't configured it).
 */
export function serviceLinks(me: Me | null): ServiceLink[] {
  const c = me?.connections;
  if (!c || PROVIDER_IDS.some((id) => !c[id])) return [];
  const any = CONNECTION_IDS.some((id) => c[id] && c[id].state !== "none");
  return CONNECTION_IDS.flatMap((id): ServiceLink[] => {
    const own = c[id];
    if (!own || (own.state === "none" ? !any : own.state === "connected")) return [];
    const { label } = sourceSpec(id);
    const link = { provider: id, href: `/account#connection-${id}` };
    if (!own.available) return [{ ...link, label: `${label} setup`, kind: "setup" }];
    return [own.state === "none" ? { ...link, label: `Connect ${label}`, kind: "connect" } : { ...link, label: `Reconnect ${label}`, kind: "reconnect" }];
  });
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

/** One library page for every connected collection, such as Books, Movies, TV (Shows, Seasons, Episodes) and Imports. */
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
  const available = collectionOptions(me, bookCount, imports.length);
  const [picked, setPicked] = useState<Collection | null>(null);
  const [unitPick, setUnitPick] = useState<Partial<Record<Collection, Unit>>>({});
  const [importPick, setImportPick] = useState<string | null>(null);
  const current = picked && available.includes(picked) ? picked : (available[0] ?? null);
  const units = current ? collectionUnits(current) : [];
  const unit = (current && unitPick[current]) ?? units[0];
  const importId = importPick && imports.some((i) => i.id === importPick) ? importPick : (imports[0]?.id ?? null);

  const links = serviceLinks(me);
  const switcher =
    available.length > 1 || units.length > 1 || (current === "imports" && imports.length > 1) || links.length > 0 ? (
      <div className="lb-switch">
        {available.length > 1 && <Seg<Collection> label="Collection" value={current!} options={available.map((c) => ({ value: c, label: collectionLabel(c) }))} onChange={setPicked} />}
        {current && units.length > 1 && <Seg<Unit> label={`${collectionLabel(current)} unit`} value={unit} options={units.map((u) => ({ value: u, label: copyForUnit(u).label }))} onChange={(u) => setUnitPick((p) => ({ ...p, [current]: u }))} />}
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
  if (!isMediaUnit(unit)) return <BookLibrary switcher={switcher} />;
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

  const view = useMemo(() => queryBooks(books, { dq, status, forms, classes, genres, unknownForm, showRemoved, sort, dir }), [books, dq, status, forms, classes, genres, unknownForm, showRemoved, sort, dir]);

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
    const draft = selectionDraft("book", null, chosen.map((b) => b.id));
    sessionStorage.setItem("bs_new_include", JSON.stringify(draft.ids));
    router.push(draft.path);
  };
  const filtered = status.length + forms.length + classes.length + genres.length > 0 || unknownForm || showRemoved || dq.trim() !== "";
  const clearFilters = () => (setStatus([]), setForms([]), setClasses([]), setGenres([]), setUnknownForm(false), setShowRemoved(false), setQ(""));
  const activeFilters = status.length + forms.length + classes.length + genres.length + Number(unknownForm) + Number(showRemoved);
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
        <Filters active={activeFilters} filtered={filtered} onClear={clearFilters}>
          <FilterChip label="Status" selected={status} onChange={setStatus} options={Object.entries(STATUS_LABEL).map(([k, v]) => ({ key: Number(k), label: v, count: books.filter((b) => !b.removed && b.status === Number(k)).length }))} />
          <FilterChip label="Form" selected={forms} onChange={setForms} options={FORMS.map((f) => ({ key: f as string, label: FORM_LABEL[f], count: books.filter((b) => !b.removed && b.form === f).length }))} />
          <FilterChip label="Fiction / Nonfiction" selected={classes} onChange={setClasses} options={CLASSIFICATIONS.map((f) => ({ key: f as string, label: CLASSIFICATION_LABEL[f], count: books.filter((b) => !b.removed && b.classification === f).length }))} />
          <FilterChip label="Genre" selected={genres} onChange={setGenres} options={genreOpts} search />
          <FilterToggle label="Unknown form" on={unknownForm} onChange={setUnknownForm} />
          {removedCount > 0 && <FilterToggle label="Removed from Hardcover" count={removedCount} on={showRemoved} onChange={setShowRemoved} />}
        </Filters>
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

/** The line under a title: the file's subtitle, or the year and (for seasons and episodes) nothing more. */
const mediaLine = (m: MediaItem) => m.subtitle[0] ?? (m.releaseYear != null ? String(m.releaseYear) : "");

function MediaDetail({ item, onClose }: { item: MediaItem; onClose: () => void }) {
  const title = mediaTitle(item);
  const screen = item.unit !== "item";
  const { parent, ruleFields, watchStatuses } = unitSpec(item.unit);
  const copy = copyForUnit(item.unit);
  const known = item.airedRegular != null && item.watchedRegular != null && item.airedRegular > 0;
  return (
    <Dialog open onClose={onClose} label={title} wide>
      <div className="lb-detail">
        <div className="lb-detail-art">
          <Cover image={item.image} title={title} author={mediaLine(item)} width="100%" eager />
        </div>
        <div className="lb-detail-body">
          <div className="eyebrow">
            {item.source === "import" ? "From your file" : `From ${sourceSpec(item.source).label}`}
            {item.removed ? ` · ${goneFrom(item.source) ?? "Removed"}` : ""}
          </div>
          <h2>{title}</h2>
          {item.subtitle.length > 0 && <p className="lb-by">{item.subtitle.join(" · ")}</p>}
          {screen && (
            <dl className="lb-facts">
              {item.show && parent && (
                <div>
                  <dt>{copyForUnit(parent).One}</dt>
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
              {ruleFields.includes("releaseYear") && (
                <div>
                  <dt>Released</dt>
                  <dd className="num">{item.releaseYear ?? "—"}</dd>
                </div>
              )}
              <div>
                <dt>{copy.times}</dt>
                <dd className="num">{item.plays}</dd>
              </div>
              <div>
                <dt>{copy.first}</dt>
                <dd>{date(item.firstWatched)}</dd>
              </div>
              <div>
                <dt>{copy.last}</dt>
                <dd>{date(item.lastWatched)}</dd>
              </div>
              {ruleFields.includes("rating") && (
                <div>
                  <dt>Your rating</dt>
                  <dd className="num">{item.rating != null && item.rating > 0 ? `${item.rating} / ${item.ratingMax}` : "—"}</dd>
                </div>
              )}
              {watchStatuses.includes("watchlist") && (
                <div>
                  <dt>Watchlist</dt>
                  <dd>{item.watchlisted ? (item.watchlistedAt ? `Since ${date(item.watchlistedAt)}` : "On your watchlist") : "—"}</dd>
                </div>
              )}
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
          <ItemLink item={item} className="lb-link" />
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
  const sorts = useMemo(() => mediaSorts(unit), [unit]);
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

  const view = useMemo(() => queryMedia(items, { dq, statuses, genres, showRemoved, sort, dir }), [items, dq, statuses, genres, showRemoved, sort, dir]);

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
    const draft = selectionDraft(unit, importId, [...selected].filter((id) => byId.has(id)));
    sessionStorage.setItem("bs_new_include", JSON.stringify(draft.ids));
    router.push(draft.path);
  };
  const filtered = statuses.length + genres.length > 0 || showRemoved || dq.trim() !== "";
  const clearFilters = () => (setStatuses([]), setGenres([]), setShowRemoved(false), setQ(""));
  const activeFilters = statuses.length + genres.length + Number(showRemoved);
  const total = live.length;
  const source = unit === "item" ? "your file" : sourceSpec(sourceOf(unit)).label;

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
          <Filters active={activeFilters} filtered={filtered} onClear={clearFilters}>
            {statusOpts.length > 0 && <FilterChip<WatchStatus> label="Watch status" selected={statuses} onChange={setStatuses} options={statusOpts} />}
            {genreOpts.length > 0 && <FilterChip label="Genre" selected={genres} onChange={setGenres} options={genreOpts} search />}
            {removedCount > 0 && <FilterToggle label={`No longer on ${source}`} count={removedCount} on={showRemoved} onChange={setShowRemoved} />}
          </Filters>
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
                  <i>{m.removed ? (goneFrom(m.source) ?? "Removed") : line || (screen ? (m.plays ? `${copy.finished.charAt(0).toUpperCase()}${copy.finished.slice(1)} ${m.plays}×` : m.watchlisted ? "On your watchlist" : "\u00a0") : "\u00a0")}</i>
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

      <UnitCredit units={[unit]} />
      {detail && <MediaDetail item={detail} onClose={closeDetail} />}
    </div>
  );
}
