"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Ellipsis, Eye, FileUp, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { ApiError, del, get, patch, post } from "@/client/api";
import { useLibrary, useMe, useMediaLibrary, type Me } from "@/client/library";
import { reloadShelves, useShelves } from "@/client/shelves";
import { linkProvider } from "@/client/signin";
import { group, mediaEntities, primarySeries } from "@/domain/entities";
import { matchesClause, matchesMediaClause, resolve, resolveMedia, validateRule, type Membership } from "@/domain/rules";
import { TEMPLATES, templateById, templateFor, templatesFor, type Template } from "@/domain/templates";
import { isMedia, itemSubtitle, itemTitle, unitOf, type LibraryItem, type MediaItem, type MediaUnit } from "@/domain/media";
import { DEFAULT_QUESTION, UNITS, type Book, type Clause, type Grouping, type RuleGroup, type Seed, type ShelfConfig, type Unit } from "@/domain/types";
import { collectionLabel, collectionOf, collectionsOf, collectionUnits, CONNECTION_IDS, isConnection, isFileUnit, isProvider, SOURCE_IDS, sourceOf, sourceSpec, type Collection, type ConnectionId } from "@/domain/registry";
import type { ShelfPayload } from "@/server/shelves";
import { copyForUnit, typeLabel, type UiCopy } from "./copy";
import { Cover } from "./Cover";
import { ImportPile } from "./ImportPile";
import { boundedName, suggestPileName } from "./pileName";
import { PilePicker } from "./PilePicker";
import { UnitCredit } from "./UnitCredit";
import { CoverWall } from "./Library";
import { useSizeClass } from "./adaptive";
import { Dialog, Menu, useToast } from "./primitives";
import { completeNativeEditor, nativeEditorSelection, useNativeControls } from "./useNativeControls";
import { buildLookup, clauseLabel, Rules } from "./Rules";
import "./editor.css";

// ---------------------------------------------------------------- draft

type Draft = {
  name: string;
  question: string;
  rule: RuleGroup;
  mode: "live" | "frozen";
  frozenIds: number[];
  /** Create mode only: the frozen ids were chosen by hand (e.g. from the library), not snapshotted from rules. */
  pinned: boolean;
  include: number[];
  omit: number[];
  grouping: Grouping;
  seed: Seed;
  topN: number | null;
  /** What the pile compares; fixed once created. */
  unit: Unit;
  /** The saved config named its unit (every non-book pile; book piles from before SwipeSort don't). */
  explicitUnit: boolean;
  /** Imported (`item`) piles: the import they draw from. */
  importId: string | null;
};

/** Who is in the pile, apart from the rules: what choosing by hand replaces, and "Use rules" puts back. */
type Members = Pick<Draft, "mode" | "pinned" | "frozenIds" | "include" | "omit">;
const membersOf = ({ mode, pinned, frozenIds, include, omit }: Members): Members => ({ mode, pinned, frozenIds, include, omit });
const BY_RULES: Members = { mode: "live", pinned: false, frozenIds: [], include: [], omit: [] };
const NO_RULES: RuleGroup = { kind: "group", mode: "all", children: [] };
/** The most members a frozen pile can save (`ShelfConfig`). */
const MAX_FROZEN = 20_000;

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

function draftFrom(name: string, question: string, c: ShelfConfig): Draft {
  const frozen = c.membership.mode === "frozen";
  return {
    name,
    question,
    rule: clone(c.rule),
    mode: frozen ? "frozen" : "live",
    frozenIds: c.membership.mode === "frozen" ? [...c.membership.bookIds] : [],
    pinned: frozen,
    include: [...c.include],
    omit: [...c.omit],
    grouping: clone(c.grouping),
    seed: c.seed,
    topN: c.topN,
    unit: unitOf(c),
    explicitUnit: c.unit != null,
    importId: c.importId ?? null,
  };
}

/** The unit and import fields of a config: absent for book piles that never named a unit. */
function unitFields(d: Pick<Draft, "unit" | "explicitUnit" | "importId">): Pick<ShelfConfig, "unit" | "importId"> {
  return { ...(d.explicitUnit || d.unit !== "book" ? { unit: d.unit } : {}), ...(d.importId ? { importId: d.importId } : {}) };
}

function toConfig(d: Draft): ShelfConfig {
  return {
    rule: d.rule,
    membership: d.mode === "frozen" ? { mode: "frozen", bookIds: d.frozenIds } : { mode: "live" },
    include: d.include,
    omit: d.omit,
    grouping: d.grouping,
    seed: d.seed,
    topN: d.topN,
    ...unitFields(d),
  };
}

/** A `?type=` value: one of the pile units, or null. */
export function parseUnit(raw: string | null | undefined): Unit | null {
  return raw && (UNITS as readonly string[]).includes(raw) ? (raw as Unit) : null;
}

/** Starting points for a new pile of a unit (books: the template list; others: the watch presets). */
function startingTemplate(unit: Unit, templateId: string | null | undefined): Template | null {
  if (unit === "book") return templateById(templateId) ?? TEMPLATES.find((t) => t.id === "blank")!;
  return templateFor(unit, templateId) ?? templatesFor(unit)[0] ?? null;
}

function initialDraft(unit: Unit, templateId: string | null | undefined, importId: string | null): Draft {
  const copy = copyForUnit(unit);
  const tpl = startingTemplate(unit, templateId);
  if (unit === "book") {
    const t = tpl!;
    return draftFrom("", t.question ?? DEFAULT_QUESTION, clone(t.config));
  }
  const base: ShelfConfig = tpl ? clone(tpl.config) : { rule: { kind: "group", mode: "all", children: [] }, membership: { mode: "live" }, include: [], omit: [], grouping: { series: "individual", seriesOverrides: {}, seriesChoice: {}, custom: [] }, seed: { kind: "fresh" }, topN: null };
  return draftFrom("", copy.question, { ...base, unit, ...(unit === "item" && importId ? { importId } : {}) });
}

function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function leaves(g: RuleGroup): Clause[] {
  return g.children.flatMap((c) => ("kind" in c ? leaves(c) : [c]));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const sameRule = (a: RuleGroup, b: RuleGroup) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- small pieces

function Section({ id, title, hint, children }: { id?: string; title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="ed-sec" id={id} aria-labelledby={id ? `${id}-h` : undefined}>
      <h2 id={id ? `${id}-h` : undefined}>{title}</h2>
      {hint && <p className="ed-hint">{hint}</p>}
      {children}
    </section>
  );
}

function Seg<T extends string>({ value, options, onChange, label, disabled }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string; disabled?: boolean }) {
  return (
    <div className="ed-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function BookChip({ book, label, onRemove, verb }: { book: LibraryItem | undefined; label: string; onRemove: () => void; verb: string }) {
  const title = book ? itemTitle(book) : label;
  return (
    <span className="ed-chip">
      <span className="ed-chip-t">{title}</span>
      <button type="button" aria-label={`${verb} ${title}`} onClick={onRemove}>
        <X size={12} />
      </button>
    </span>
  );
}

// ---------------------------------------------------------------- preview

type PreviewProps = {
  loaded: boolean;
  n: number;
  m: number;
  k: number;
  items: LibraryItem[];
  omitSet: Set<number>;
  selected: Set<number>;
  selecting: boolean;
  setSelecting: (v: boolean) => void;
  onCell: (b: LibraryItem) => void;
  zero: ReactNode | null;
  resetKey: string;
  dialog?: boolean;
  copy: UiCopy;
};

function Preview(p: PreviewProps) {
  const phone = useSizeClass() === "compact";
  return (
    <div className={`ed-preview ${p.dialog ? "in-dialog" : ""}`}>
      <div className="ed-stats" aria-live="polite">
        <div>
          <b className="num">{p.n.toLocaleString()}</b>
          <span>{p.copy.noun(p.n)}</span>
        </div>
        <div>
          <b className="num">{p.m.toLocaleString()}</b>
          <span>{p.m === 1 ? "competitor" : "competitors"}</span>
        </div>
        {p.copy.isBook && (
          <div className={p.k > 0 ? "warn" : ""}>
            <b className="num">{p.k.toLocaleString()}</b>
            <span>unknown form or type</span>
          </div>
        )}
      </div>
      {p.copy.isBook && (
        <div className="ed-preview-tools">
          <Seg
            label="What clicking a cover does"
            value={p.selecting ? "select" : "adjust"}
            options={[
              { value: "adjust", label: "Omit books" },
              { value: "select", label: "Select for a group" },
            ]}
            onChange={(v) => p.setSelecting(v === "select")}
          />
        </div>
      )}
      {!p.loaded ? (
        <div className="ed-zero">
          <h3>Loading your library…</h3>
          <p>Matching {p.copy.plural} appear here as soon as it arrives.</p>
        </div>
      ) : p.zero ? (
        <div className="ed-zero">{p.zero}</div>
      ) : (
        <CoverWall
          className="ed-wall"
          label={`${p.copy.Many} in this pile`}
          items={p.items}
          itemKey={(b) => b.id}
          minCell={phone ? 64 : 72}
          gap={8}
          pad={12}
          resetKey={p.resetKey}
          renderItem={(b) => {
            const omitted = p.omitSet.has(b.id);
            const sel = p.selected.has(b.id);
            const title = itemTitle(b);
            const sub = itemSubtitle(b)[0];
            return (
              <button
                type="button"
                className="ed-cell"
                data-omitted={omitted}
                data-selected={sel}
                aria-pressed={p.selecting ? sel : omitted}
                aria-label={`${title}${sub ? (p.copy.isBook ? ` by ${sub}` : `, ${sub}`) : ""}. ${p.selecting ? (sel ? "Selected" : "Not selected") : omitted ? "Omitted. Press to put back." : "Press to omit."}`}
                title={`${title}${sub ? ` — ${sub}` : ""}`}
                onClick={() => p.onCell(b)}
              >
                <Cover image={b.image} title={title} author={sub} width="100%" />
              </button>
            );
          }}
        />
      )}
      <UnitCredit units={[p.copy.unit]} />
      <p className="ed-preview-note">{p.selecting ? "Choose the covers to combine into one competitor." : "Click a cover to leave it out. Click it again to put it back."}</p>
    </div>
  );
}

// ---------------------------------------------------------------- type picker & connect

const CHOICES = [...new Set(SOURCE_IDS.flatMap(collectionsOf))].map((c) => ({ value: c, label: isFileUnit(collectionUnits(c)[0]) ? "Import file" : collectionLabel(c) }));

/** What to rank (Books, Movies, TV, Import file…), plus the exact unit once a type has several (Shows, Seasons, Episodes). */
function TypePicker({ unit, onChange }: { unit: Unit; onChange: (u: Unit) => void }) {
  const choice = collectionOf(unit);
  const units = collectionUnits(choice);
  return (
    <div className="ed-type">
      <Seg<Collection> label="Pile type" value={choice} options={CHOICES} onChange={(c) => onChange(c === choice ? unit : collectionUnits(c)[0])} />
      {units.length > 1 && <Seg<Unit> label="Compare" value={unit} options={units.map((u) => ({ value: u, label: copyForUnit(u).label }))} onChange={onChange} />}
    </div>
  );
}

/** The type of a pile that already exists: shown, never changed. */
const TypeLabel = ({ unit }: { unit: Unit }) => <p className="ed-type-label faint">{typeLabel(unit)}</p>;

/** Shown instead of the draft when the chosen type's service isn't connected yet. */
function ConnectFirst({ provider, unit, onImport }: { provider: ConnectionId; unit: Unit; onImport?: () => void }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server wants a fresh sign-in before linking: verify on the service's Account row.
  const [reauthAsked, setReauth] = useState(false);
  const reauth = reauthAsked || me?.account.recentAuth === false;
  const { label } = sourceSpec(provider);
  const copy = copyForUnit(unit);
  const available = me?.connections?.[provider]?.available ?? false;
  const row = `/account#connection-${provider}`;
  const connect = async () => {
    if (!isProvider(provider)) return;
    setBusy(true);
    setError(null);
    try {
      // The page moves on to the provider, or stays when the user backs out of the system sheet.
      if ((await linkProvider(provider)) === "cancelled") setBusy(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === "reauth") setReauth(true);
      else setError(e instanceof ApiError ? e.message : `Couldn't connect ${label}. Check your connection and try again.`);
      setBusy(false);
    }
  };
  return (
    <div className="ed-zero standalone ed-connect">
      <h3>Connect {label} first</h3>
      <p>
        {available
          ? `Your ${copy.plural} come from ${label}. Connect it, and once your library arrives you can build this pile from it.`
          : `${label} is not configured on this server, so there are no ${copy.plural} to rank yet.`}
      </p>
      <div className="ed-connect-actions">
        {available && !isProvider(provider) && (
          <Link className="btn primary" href={row}>
            Connect {label}
          </Link>
        )}
        {available && isProvider(provider) && !reauth && (
          <button type="button" className="btn primary" disabled={busy} onClick={() => void connect()}>
            {busy ? "Connecting…" : `Connect ${label}`}
          </button>
        )}
        {available && isProvider(provider) && reauth && (
          <Link className="btn primary" href={row}>
            Verify your sign-in to connect {label}
          </Link>
        )}
        {!available && (
          <Link className="btn" href={row}>
            {label} setup
          </Link>
        )}
        {onImport && (
          <button type="button" className="btn" onClick={onImport}>
            Import a file instead
          </button>
        )}
      </div>
      {error && (
        <p className="ed-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The first type of the first service the account ever connected (books before movies); books until the account is known. */
function defaultUnit(me: Me | null): Unit {
  const c = me?.connections;
  const id = c && CONNECTION_IDS.find((s) => c[s] && c[s].state !== "none");
  return id ? sourceSpec(id).units[0] : "book";
}

/** A connection that was never made: the type needs a Connect step before drafting. */
function needsConnect(me: Me | null, unit: Unit): ConnectionId | null {
  const source = sourceOf(unit);
  return isConnection(source) && me?.connections?.[source]?.state === "none" ? source : null;
}

// ---------------------------------------------------------------- editor

type Mode = "create" | "edit";

/**
 * New pile (with its type picker) and Edit pile. A new pile's type is in the URL (`/new?type=movie`;
 * `?template=` is always books); importing a file opens the column mapper instead of the draft.
 */
export function ShelfEditor(p: { mode: Mode; shelfId?: string; templateId?: string | null; type?: string | null }) {
  const sp = useSearchParams();
  const me = useMe();
  // The type chosen here, valid while the URL is the one it was chosen on or the one it wrote.
  const [picked, setPicked] = useState<{ unit: Unit; from: string; to: string } | null>(null);
  const [name, setName] = useState("");
  const nameOverride = { value: name, onChange: setName };
  if (p.mode === "edit") return <DraftEditor mode="edit" shelfId={p.shelfId} />;
  const search = sp.toString();
  const from = sp.get("from");
  // `?template=` always means books; otherwise the type comes from the URL.
  const urlUnit = p.templateId ? "book" : (parseUnit(sp.get("type")) ?? parseUnit(p.type));
  const importId = sp.get("import");
  if (from) return <DraftEditor mode="create" from={from} nameOverride={nameOverride} />;
  const pick = picked && (search === picked.from || search === picked.to) ? picked.unit : null;
  const unit: Unit = pick ?? urlUnit ?? defaultUnit(me);
  const choose = (u: Unit) => {
    if (u === unit) return;
    const to = `type=${u}`;
    setPicked({ unit: u, from: search, to });
    // A shallow URL update (Next keeps useSearchParams in sync): the type is shareable and survives reload.
    window.history.replaceState(window.history.state, "", `/new?${to}`);
  };
  const picker = <TypePicker unit={unit} onChange={choose} />;
  const provider = needsConnect(me, unit);
  if ((unit === "item" && !importId) || provider)
    return (
      <div className="page ed-page">
        <header className="ed-head">
          <div className="ed-head-main">
            <Link className="ed-back" href="/">
              <ChevronLeft size={16} /> Piles
            </Link>
            <h1>New pile</h1>
            {picker}
          </div>
        </header>
        <div className="ed-solo">{provider ? <ConnectFirst provider={provider} unit={unit} onImport={() => choose("item")} /> : <ImportPile nameOverride={nameOverride} />}</div>
      </div>
    );
  return <DraftEditor key={`${unit}|${importId ?? ""}`} mode="create" unit={unit} importId={unit === "item" ? importId : null} templateId={p.templateId} picker={picker} nameOverride={nameOverride} />;
}

type DraftProps = { mode: Mode; shelfId?: string; templateId?: string | null; unit?: Unit; importId?: string | null; from?: string | null; picker?: ReactNode; nameOverride?: { value: string; onChange: (value: string) => void } };

function DraftEditor(p: DraftProps) {
  const router = useRouter();
  const sp = useSearchParams();
  const toast = useToast();
  const edit = p.mode === "edit";
  const from = !edit ? (p.from ?? null) : null;
  const includeFlag = !edit && sp.get("include") === "1";
  const [d, setD] = useState<Draft>(() => initialDraft(p.unit ?? "book", edit ? null : p.templateId, p.importId ?? null));
  const unit = d.unit;
  const copy = copyForUnit(unit);
  const isBook = unit === "book";
  const bookLib = useLibrary();
  const mediaLib = useMediaLibrary(isBook ? null : (unit as MediaUnit), d.importId);
  const books: Book[] = bookLib.books;
  const items: LibraryItem[] = isBook ? books : mediaLib.items;
  const lists = isBook ? bookLib.lists : [];
  const loaded = isBook ? bookLib.loaded : mediaLib.loaded;
  const { shelves } = useShelves();
  // When the editor pane is too narrow for the side preview, CSS hides it (a container query on the
  // pane in editor.css) and "Preview books" opens it in a dialog. CSS owns the threshold; this asks it.
  const previewInDialog = () => {
    const side = document.querySelector(".ed-side");
    return !side || getComputedStyle(side).display === "none";
  };

  const set = useCallback((patchDraft: Partial<Draft>) => setD((x) => ({ ...x, ...patchDraft })), []);
  const [ready, setReady] = useState(!edit && !from && !includeFlag);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [orig, setOrig] = useState<{ name: string; question: string } | null>(null);
  const [fromName, setFromName] = useState<string | null>(null);
  const [fromBaseline, setFromBaseline] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [previewOpen, setPreviewOpen] = useState(false);
  /** Set while the members are chosen by hand: the membership from before, for going back to rules. */
  const [byHand, setByHand] = useState<Members | null>(null);
  /** The picks from before going back to rules, for changing your mind. */
  const lastPicks = useRef<number[] | null>(null);
  /** By hand in a narrow pane: the covers or everything else about the pile. */
  const [panel, setPanel] = useState<"items" | "options">("items");
  const [groupName, setGroupName] = useState("");
  const [showAllSeries, setShowAllSeries] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [qDialog, setQDialog] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [diff, setDiff] = useState<{ added: LibraryItem[]; removed: LibraryItem[]; gone: number; ids: number[] } | null>(null);
  const [addQ, setAddQ] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const questionRef = useRef<HTMLInputElement>(null);
  const booted = useRef(false);
  const writing = useRef(false);

  // Load an existing shelf (edit, or the source of a duplicate) or the library selection, once.
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    if (edit && p.shelfId) {
      get<ShelfPayload>(`/api/shelves/${p.shelfId}`)
        .then((r) => {
          setD(draftFrom(r.shelf.name, r.shelf.question, r.shelf.config));
          setRevision(r.shelf.revision);
          setOrig({ name: r.shelf.name, question: r.shelf.question });
          setReady(true);
        })
        .catch((e) => setLoadError(e instanceof ApiError && e.status === 404 ? "That pile doesn't exist any more." : "This pile couldn't be loaded."));
    } else if (from) {
      get<ShelfPayload>(`/api/shelves/${from}`)
        .then((r) => {
          const x = draftFrom(r.shelf.name, r.shelf.question, r.shelf.config);
          setD({ ...x, seed: { kind: "shelf", shelfId: r.shelf.id, name: r.shelf.name } });
          setFromName(r.shelf.name);
          setFromBaseline(JSON.stringify([x.unit, x.rule, x.grouping]));
          setReady(true);
          setTimeout(() => questionRef.current?.select(), 50);
        })
        .catch(() => setLoadError("The pile to copy couldn't be loaded."));
    } else if (includeFlag) {
      void (async () => {
        let ids: unknown;
        try {
          const raw = sessionStorage.getItem("bs_new_include");
          sessionStorage.removeItem("bs_new_include");
          ids = raw === null ? await nativeEditorSelection() : JSON.parse(raw);
        } catch { ids = []; }
        const chosen = Array.isArray(ids) ? ids.filter((i): i is number => Number.isSafeInteger(i) && i > 0) : [];
        if (chosen.length) {
          setD((x) => ({ ...x, mode: "frozen", pinned: true, frozenIds: chosen }));
          setByHand(BY_RULES);
        }
        setReady(true);
      })();
    }
  }, [edit, p.shelfId, from, includeFlag]);

  // ---- derived preview
  const frozenSet = d.mode === "frozen" && (edit || d.pinned);
  const effective = useMemo<ShelfConfig>(
    () => ({
      rule: d.rule,
      membership: frozenSet ? { mode: "frozen", bookIds: d.frozenIds } : { mode: "live" },
      include: d.include,
      omit: d.omit,
      grouping: d.grouping,
      seed: d.seed,
      topN: d.topN,
      ...unitFields(d),
    }),
    [d, frozenSet],
  );
  const dEffective = useDeferredValue(effective);
  const byId = useMemo(() => new Map<number, LibraryItem>(items.map((b) => [b.id, b])), [items]);
  const membership = useMemo<Membership<LibraryItem>>(
    () => (isBook ? resolve(dEffective, items as Book[]) : resolveMedia(dEffective, items as MediaItem[])),
    [dEffective, items, isBook],
  );
  const grouped = useMemo(
    () => (isBook ? group(membership.members as Book[], dEffective.grouping) : mediaEntities(membership.members as MediaItem[])),
    [membership, dEffective.grouping, isBook],
  );
  const omitSet = useMemo(() => new Set(d.omit), [d.omit]);
  const wallBooks = useMemo(() => {
    const extra = membership.omitted.map((id) => byId.get(id)).filter((b): b is LibraryItem => !!b);
    return [...membership.members, ...extra].sort((a, b) => itemTitle(a).localeCompare(itemTitle(b)));
  }, [membership, byId]);
  const unknownCount = useMemo(() => (isBook ? (membership.members as Book[]).filter((b) => b.form === "unknown" || b.classification === "unknown").length : 0), [membership, isBook]);
  const n = membership.members.length;
  const m = grouped.entities.length;
  const lookup = useMemo(() => buildLookup(isBook ? books : [], lists, isBook ? [] : (items as MediaItem[])), [isBook, books, lists, items]);
  const memberIds = useMemo(() => new Set(membership.members.map((b) => b.id)), [membership]);

  const zero = useMemo<ReactNode | null>(() => {
    if (n > 0 || !loaded) return null;
    const live = items.filter((b) => !b.removed);
    const hit = (b: LibraryItem, c: Clause) => (isMedia(b) ? matchesMediaClause(b, c) : matchesClause(b, c));
    let why: ReactNode;
    if (!live.length) why = `Your library has no ${copy.plural} yet, so nothing can match.`;
    else if (membership.omitted.length > 0) why = `You've left out all ${plural(membership.omitted.length, `matching ${copy.singular}`)}. Put some back by clicking them.`;
    else if (frozenSet) why = `This pile is frozen with no ${copy.plural}. Switch to Live, or refresh the membership from your rules.`;
    else {
      const ls = leaves(d.rule);
      if (!ls.length) why = "Nothing matched, even with no conditions.";
      else {
        const counts = ls.map((c) => ({ c, n: live.filter((b) => hit(b, c)).length }));
        const worst = counts.reduce((a, b) => (b.n < a.n ? b : a));
        why = (
          <>
            The most restrictive condition is <b>“{clauseLabel(worst.c, lookup, unit)}”</b>, which {worst.n === 0 ? `matches none of your ${copy.plural}` : `matches only ${plural(worst.n, copy.singular, copy.plural)}`}. Loosen it, remove it, or change how the conditions combine.
          </>
        );
      }
    }
    return (
      <>
        <h3>Nothing matches yet</h3>
        <p>{why}</p>
        <p className="faint">SwipeSort won&apos;t widen a rule for you. You can still save an empty pile and add {copy.plural} by hand.</p>
      </>
    );
  }, [n, loaded, items, membership.omitted.length, frozenSet, d.rule, lookup, copy, unit]);

  // ---- grouping data (books only)
  const seriesRows = useMemo(() => {
    if (!isBook) return [];
    const custom = new Set(dEffective.grouping.custom.flatMap((g) => g.bookIds));
    const rows = new Map<number, { id: number; name: string; count: number }>();
    for (const b of membership.members as Book[]) {
      if (custom.has(b.id)) continue;
      const s = primarySeries(b, dEffective.grouping);
      if (!s) continue;
      const r = rows.get(s.id);
      if (r) r.count++;
      else rows.set(s.id, { id: s.id, name: s.name, count: 1 });
    }
    return [...rows.values()].filter((r) => r.count >= 2).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [membership, dEffective.grouping, isBook]);
  const selectedMembers = useMemo(() => [...selected].filter((id) => memberIds.has(id)), [selected, memberIds]);

  // ---- actions
  const toggleOmit = useCallback(
    (b: LibraryItem) =>
      setD((x) => {
        if (x.include.includes(b.id)) return { ...x, include: x.include.filter((i) => i !== b.id) };
        if (x.omit.includes(b.id)) return { ...x, omit: x.omit.filter((i) => i !== b.id) };
        return { ...x, omit: [...x.omit, b.id] };
      }),
    [],
  );
  const toggleSelect = useCallback((b: LibraryItem) => setSelected((s) => (s.has(b.id) ? new Set([...s].filter((i) => i !== b.id)) : new Set(s).add(b.id))), []);
  const togglePick = useCallback((id: number) => setD((x) => ({ ...x, frozenIds: x.frozenIds.includes(id) ? x.frozenIds.filter((i) => i !== id) : [...x.frozenIds, id] })), []);
  const onCell = useCallback((b: LibraryItem) => (selecting && isBook ? toggleSelect(b) : toggleOmit(b)), [selecting, isBook, toggleSelect, toggleOmit]);
  const setGrouping = (g: Partial<Grouping>) => set({ grouping: { ...d.grouping, ...g } });

  const setMembership = (mode: "live" | "frozen") => {
    if (mode === d.mode) return;
    if (mode === "frozen") {
      // Editing an existing shelf snapshots the current members now; a new one is snapshotted by the server on save.
      if (edit) set({ mode, frozenIds: membership.members.map((b) => b.id) });
      else set({ mode, pinned: d.pinned });
    } else set({ mode });
  };

  // ---- choosing by hand
  const chooseByHand = () => {
    const { members, unavailable } = isBook ? resolve(effective, items as Book[]) : resolveMedia(effective, items as MediaItem[]);
    const now = members.map((b) => b.id);
    // A new pile starts empty: its rules' matches aren't choices you made.
    const fresh = !edit && !from;
    // Frozen members the library no longer has can't be picked, but are kept in case they come back.
    const gone = frozenSet ? unavailable.filter((id) => !d.omit.includes(id)) : [];
    setByHand(membersOf(d));
    set({ mode: "frozen", pinned: true, frozenIds: lastPicks.current ?? (fresh ? [] : [...now, ...gone]), include: [], omit: [] });
    setPanel("items");
    setSelecting(false);
    setSelected(new Set());
    setAddQ("");
  };
  const backToRules = () => {
    if (!byHand) return;
    lastPicks.current = d.frozenIds;
    set(byHand);
    setByHand(null);
  };
  const picked = useMemo(() => new Set(d.frozenIds), [d.frozenIds]);
  const clearPicks = () => set({ frozenIds: d.frozenIds.filter((id) => byId.get(id)?.removed !== false) });
  const openRefresh = () => {
    const live: ShelfConfig = { ...effective, membership: { mode: "live" } };
    const fresh: Membership<LibraryItem> = isBook ? resolve(live, items as Book[]) : resolveMedia(live, items as MediaItem[]);
    const freshIds = new Set(fresh.members.map((b) => b.id));
    const cur = new Set(membership.members.map((b) => b.id));
    setDiff({
      added: fresh.members.filter((b) => !cur.has(b.id)),
      removed: membership.members.filter((b) => !freshIds.has(b.id)),
      gone: membership.unavailable.length,
      ids: fresh.members.map((b) => b.id),
    });
  };
  const closeDiff = useCallback(() => setDiff(null), []);
  const closeQ = useCallback(() => setQDialog(null), []);
  const closeDelete = useCallback(() => setDeleteOpen(false), []);
  const closePreview = useCallback(() => setPreviewOpen(false), []);

  const makeGroup = () => {
    const name = groupName.trim();
    if (!name || !selectedMembers.length) return;
    const taken = new Set(selectedMembers);
    const kept = d.grouping.custom.map((g) => ({ ...g, bookIds: g.bookIds.filter((id) => !taken.has(id)) })).filter((g) => g.bookIds.length);
    setGrouping({ custom: [...kept, { id: uuid(), name: name.slice(0, 80), bookIds: selectedMembers.slice(0, 500) }] });
    setGroupName("");
    setSelected(new Set());
    setSelecting(false);
  };

  const addMatches = useMemo(() => {
    const needle = addQ.trim().toLowerCase();
    if (needle.length < 2) return [];
    const out: LibraryItem[] = [];
    for (const b of items) {
      if (b.removed || memberIds.has(b.id)) continue;
      if (itemTitle(b).toLowerCase().includes(needle) || itemSubtitle(b).some((a) => a.toLowerCase().includes(needle))) out.push(b);
      if (out.length >= 6) break;
    }
    return out;
  }, [addQ, items, memberIds]);

  // ---- validation & save
  const invalidRule = validateRule(d.rule, unit);
  // Hand-chosen piles don't use the rules, so they aren't shown, and can't block a save or name the pile.
  const ruleError = byHand ? null : invalidRule;
  const handError = !byHand || !loaded ? null : m < 2 ? "Choose at least two items to compare." : d.frozenIds.length > MAX_FROZEN ? `A pile can hold at most ${MAX_FROZEN.toLocaleString()} ${copy.plural}.` : null;
  const generated = suggestPileName(unit, byHand ? NO_RULES : d.rule, d.grouping, lookup);
  const suggestion = fromName && fromBaseline === JSON.stringify([unit, d.rule, d.grouping]) ? boundedName(fromName, generated) : generated;
  const resolvedName = edit ? d.name.trim() : (p.nameOverride?.value.trim() || suggestion);
  const nameError = resolvedName ? null : "Give the pile a name.";
  const questionError = d.question.trim().length >= 3 ? null : "The question needs at least 3 characters.";
  const body = () => ({ name: resolvedName, question: d.question.trim(), config: toConfig(byHand && invalidRule ? { ...d, rule: NO_RULES } : d) });

  const save = async (keep = false) => {
    if (writing.current) return;
    setAttempted(true);
    setSaveError(null);
    if (nameError || questionError || handError || ruleError) {
      const field = nameError ? nameRef : questionError ? questionRef : null;
      // The field may be on the other panel: show it first.
      if (byHand) setPanel(field ? "options" : "items");
      if (field) setTimeout(() => field.current?.focus());
      if (!nameError && !questionError && !handError) document.getElementById("ed-rules")?.scrollIntoView({ block: "center" });
      return;
    }
    writing.current = true;
    setSaving(true);
    try {
      if (edit) {
        await patch(`/api/shelves/${p.shelfId}`, { revision, ...body(), ...(keep ? { questionChange: "keep" } : {}) });
        toast("Pile saved");
        void reloadShelves();
        if (!(await completeNativeEditor("saved", p.shelfId!))) router.push(`/s/${p.shelfId}`);
      } else {
        const r = await post<{ id: string }>("/api/shelves", body());
        void reloadShelves();
        if (!(await completeNativeEditor("saved", r.id))) router.push(`/s/${r.id}`);
      }
    } catch (e) {
      writing.current = false;
      if (e instanceof ApiError && e.status === 409 && e.code === "question_change") setQDialog(orig?.question ?? "");
      else setSaveError(e instanceof ApiError ? e.message : "That didn't save. Check your connection and try again.");
      setSaving(false);
    }
  };
  const startNew = async () => {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      const r = await post<{ id: string }>("/api/shelves", body());
      void reloadShelves();
      if (!(await completeNativeEditor("saved", r.id))) router.push(`/s/${r.id}`);
    } catch (e) {
      writing.current = false;
      setQDialog(null);
      setSaveError(e instanceof ApiError ? e.message : "That didn't save. Check your connection and try again.");
      setSaving(false);
    }
  };
  const remove = async () => {
    if (writing.current) return;
    writing.current = true;
    setDeleting(true);
    try {
      await del(`/api/shelves/${p.shelfId}`);
      void reloadShelves();
      if (!(await completeNativeEditor("deleted", p.shelfId!))) router.push("/");
    } catch (e) {
      writing.current = false;
      toast(e instanceof ApiError ? e.message : "The pile couldn't be deleted.");
      setDeleting(false);
      setDeleteOpen(false);
    }
  };

  const duplicate = () => router.push(`/new?from=${p.shelfId}&type=${unit}`);
  const nativeControls = useNativeControls(ready && !loadError ? {
    surface: "editor", edit, count: n, summary: `${copy.noun(n)} · ${plural(m, "competitor")}`,
    preview: !byHand, saving: saving || deleting, modal: previewOpen || !!qDialog || deleteOpen || !!diff,
  } : null, (command) => {
    if (previewOpen || qDialog || deleteOpen || diff || saving || deleting) return;
    if (command === "save") void save();
    else if (command === "preview" && !byHand) setPreviewOpen(true);
    else if (edit && command === "duplicate") duplicate();
    else if (edit && command === "delete") setDeleteOpen(true);
  });

  // ---------------------------------------------------------------- render
  if (loadError)
    return (
      <div className="page">
        <div className="page-inner ed">
          <div className="ed-zero standalone">
            <h3>{loadError}</h3>
            <Link className="btn" href="/">
              Back to piles
            </Link>
          </div>
        </div>
      </div>
    );
  if (!ready)
    return (
      <div className="page">
        <div className="page-inner ed">
          <div className="ed-zero standalone" aria-busy>
            <h3>Opening pile…</h3>
          </div>
        </div>
      </div>
    );

  const previewProps: PreviewProps = {
    loaded,
    n,
    m,
    k: unknownCount,
    items: wallBooks,
    omitSet,
    selected,
    selecting: selecting && isBook,
    setSelecting,
    onCell,
    zero,
    resetKey: `${d.mode}|${JSON.stringify(d.rule)}`,
    copy,
  };
  // Starting points only come from piles of the same type (and, for imports, the same file).
  const sameKind = (s: { unit?: Unit; importId?: string | null }) => (s.unit ?? "book") === unit && (s.importId ?? null) === (d.importId ?? null);
  const kindShelves = (shelves ?? []).filter(sameKind);
  const otherShelves = kindShelves.filter((s) => s.id !== p.shelfId);
  const seedKind = d.seed.kind;
  const visibleSeries = showAllSeries ? seriesRows : seriesRows.slice(0, 6);
  const presets = isBook ? TEMPLATES : templatesFor(unit);
  const presetMatch = presets.find((t) => t.id !== "blank" && sameRule(t.config.rule, d.rule))?.id;
  const hasRules = unit !== "item";
  const ratings = isBook ? "Hardcover stars" : `${sourceSpec(sourceOf(unit)).label} ratings`;

  return (
    <div className="page ed-page" data-by-hand={byHand ? panel : undefined} data-native-controls={nativeControls || undefined}>
      <header className="ed-head">
        <div className="ed-head-main">
          <Link className="ed-back" href={edit ? `/s/${p.shelfId}` : "/"}>
            <ChevronLeft size={16} /> {edit ? "Back to pile" : "Piles"}
          </Link>
          <h1>{edit ? "Edit pile" : "New pile"}</h1>
          {p.picker && !from ? p.picker : <TypeLabel unit={unit} />}
          <div className="ed-how">
            <Seg
              label="How to choose"
              value={byHand ? "hand" : "rules"}
              disabled={!loaded}
              options={[
                { value: "rules", label: hasRules ? "By rules" : "Whole file" },
                { value: "hand", label: "By hand" },
              ]}
              onChange={(how) => (how === "rules" ? backToRules() : byHand ? undefined : chooseByHand())}
            />
            {byHand && (
              <button type="button" className="ed-preset ed-options" aria-pressed={panel === "options"} onClick={() => setPanel(panel === "options" ? "items" : "options")}>
                Options
              </button>
            )}
          </div>
        </div>
        {edit && !nativeControls && (
          <Menu
            align="right"
            trigger={(t) => (
              <button className="btn icon" aria-label="More actions" {...t}>
                <Ellipsis size={18} />
              </button>
            )}
            items={[
              { label: "Duplicate with a new question", onSelect: duplicate },
              "sep",
              { label: "Delete pile", danger: true, onSelect: () => setDeleteOpen(true) },
            ]}
          />
        )}
      </header>

      <div className="ed-grid">
        {byHand && selecting && isBook && (
          <PilePicker
            key="group"
            items={membership.members}
            picked={selected}
            onToggle={(id) => toggleSelect(byId.get(id)!)}
            onClear={() => setSelected(new Set())}
            error={null}
            copy={copy}
            note={
              <>
                Tap the books to combine into one competitor.
                <button type="button" className="btn small" onClick={() => (setSelecting(false), setPanel("options"))}>
                  {selectedMembers.length ? "Name the group" : "Cancel"}
                </button>
              </>
            }
          />
        )}
        {byHand && !(selecting && isBook) && <PilePicker items={items} picked={picked} onToggle={togglePick} onClear={clearPicks} error={(attempted && handError) || (panel === "items" ? saveError : null)} copy={copy} />}
        <div className="ed-form">
          {fromName && (
            <p className="ed-note" role="note">
              Copying <b>{fromName}</b>. Write a new question below: its judgments are not copied. Under Starting point, the new pile learns a little from the old ranking, and you can change that.
            </p>
          )}
          <Section id="ed-name" title="Name">
            <input ref={nameRef} className="input ed-title-input" aria-label="Pile name" aria-invalid={attempted && !!nameError} maxLength={80} placeholder={edit ? "Name this pile" : suggestion} value={edit ? d.name : (p.nameOverride?.value ?? "")} onChange={(e) => edit ? set({ name: e.target.value }) : p.nameOverride?.onChange(e.target.value)} />
            {attempted && nameError && <p className="ed-error">{nameError}</p>}
          </Section>

          <Section id="ed-question" title="Question" hint={`What you'll be asked about every pair of ${copy.plural}. Changing it later can start a new pile, because the old judgments answered a different question.`}>
            <input ref={questionRef} className="input ed-q-input" aria-label="Question" aria-invalid={attempted && !!questionError} maxLength={160} value={d.question} onChange={(e) => set({ question: e.target.value })} />
            {attempted && questionError && <p className="ed-error">{questionError}</p>}
          </Section>

          {!byHand && presets.length > 0 && (
            <Section id="ed-presets" title="Presets" hint="Choosing a preset replaces the rules below.">
              <div className="ed-presets" role="group" aria-label="Rule presets">
                {presets.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="ed-preset"
                    aria-pressed={presetMatch === t.id}
                    title={t.blurb}
                    onClick={() => set({ rule: clone(t.config.rule), ...(isBook && t.config.grouping.series === "group" ? { grouping: { ...d.grouping, series: "group" as const } } : {}) })}
                  >
                    {t.name}
                  </button>
                ))}
              </div>
            </Section>
          )}

          {!byHand && hasRules && (
            <Section
              id="ed-rules"
              title="Rules"
              hint={
                frozenSet
                  ? edit
                    ? "This pile is frozen. These rules only decide what Refresh membership picks up."
                    : `This pile is pinned to the ${copy.plural} you selected, so the rules are ignored. Switch membership to Live to use them.`
                  : `Which ${copy.plural} belong. Everything here is checked live against your library.`
              }
            >
              <Rules value={d.rule} onChange={(rule) => set({ rule })} books={isBook ? books : []} lists={lists} unit={unit} items={isBook ? undefined : (items as MediaItem[])} />
              {ruleError && (
                <p className="ed-error" role="alert">
                  {ruleError}
                </p>
              )}
            </Section>
          )}

          {isBook && (
            <Section id="ed-grouping" title="Grouping" hint="Rank each book separately or group a series.">
              <Seg
                label="Series grouping"
                value={d.grouping.series}
                options={[
                  { value: "individual", label: "Each book separately" },
                  { value: "group", label: "Group series" },
                ]}
                onChange={(series) => setGrouping({ series })}
              />
              {seriesRows.length > 0 && (
                <div className="ed-sub">
                  <h3>Series in this pile</h3>
                  <ul className="ed-rows">
                    {visibleSeries.map((r) => {
                      const eff = d.grouping.seriesOverrides[String(r.id)] ?? d.grouping.series;
                      const pick = (v: "group" | "individual") => {
                        const next = { ...d.grouping.seriesOverrides };
                        if (v === d.grouping.series) delete next[String(r.id)];
                        else next[String(r.id)] = v;
                        setGrouping({ seriesOverrides: next });
                      };
                      return (
                        <li key={r.id}>
                          <span className="ed-row-t">
                            {r.name}
                            <em className="num">{plural(r.count, "book")}</em>
                          </span>
                          <Seg label={`${r.name} grouping`} value={eff} options={[{ value: "group", label: "Together" }, { value: "individual", label: "Apart" }]} onChange={pick} />
                        </li>
                      );
                    })}
                  </ul>
                  {seriesRows.length > 6 && (
                    <button type="button" className="btn small quiet" onClick={() => setShowAllSeries((v) => !v)}>
                      {showAllSeries ? "Show fewer" : `Show all ${seriesRows.length} series`}
                    </button>
                  )}
                </div>
              )}
              <div className="ed-sub">
                <h3>Custom groups</h3>
                <p className="ed-hint">Combine any books into one competitor, such as a trilogy that Hardcover lists separately.</p>
                {d.grouping.custom.length > 0 && (
                  <ul className="ed-rows">
                    {d.grouping.custom.map((g) => (
                      <li key={g.id}>
                        <span className="ed-row-t">
                          {g.name}
                          <em className="num">{plural(g.bookIds.length, "book")}</em>
                        </span>
                        <button type="button" className="btn small quiet" aria-label={`Remove group ${g.name}`} onClick={() => setGrouping({ custom: d.grouping.custom.filter((x) => x.id !== g.id) })}>
                          <X size={14} /> Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="ed-groupmaker">
                  {selectedMembers.length === 0 ? (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => {
                        setSelecting(true);
                        if (byHand) setPanel("items");
                        else if (previewInDialog()) setPreviewOpen(true);
                      }}
                    >
                      {byHand ? "Select books to group" : "Select books in the preview"}
                    </button>
                  ) : (
                    <>
                      <input className="input" aria-label="Group name" placeholder={`Name for ${plural(selectedMembers.length, "selected book")}`} maxLength={80} value={groupName} onChange={(e) => setGroupName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && makeGroup()} />
                      <button type="button" className="btn small brass" disabled={!groupName.trim()} onClick={makeGroup}>
                        Group {selectedMembers.length}
                      </button>
                      <button type="button" className="btn small quiet" onClick={() => setSelected(new Set())}>
                        Clear selection
                      </button>
                    </>
                  )}
                </div>
              </div>
            </Section>
          )}

          <Section id="ed-membership" title="Membership">
            {byHand && <p className="ed-hint">Only the {copy.plural} you pick. New ones in your library aren&apos;t added.</p>}
            {!byHand && (
              <div className="ed-choices" role="radiogroup" aria-label="Membership">
              <label className="ed-choice" data-on={d.mode === "live"}>
                <input type="radio" name="membership" checked={d.mode === "live"} onChange={() => setMembership("live")} />
                <b>Live</b>
                <span>{unit === "item" ? "Every row of the imported file." : "Updates as your library changes."}</span>
              </label>
              <label className="ed-choice" data-on={d.mode === "frozen"}>
                <input type="radio" name="membership" checked={d.mode === "frozen"} onChange={() => setMembership("frozen")} />
                <b>Frozen</b>
                <span>Just these {copy.plural}, however your library changes.</span>
              </label>
            </div>
            )}
            {edit && unit === "item" && p.shelfId && (
              <div className="ed-sub">
                <Link className="btn small" href={`/s/${p.shelfId}/update`}>
                  <FileUp size={14} /> Update from file
                </Link>
                <p className="ed-hint">Bring in a newer version of the file without losing your comparisons.</p>
              </div>
            )}
            {edit && !byHand && d.mode === "frozen" && (
              <div className="ed-sub">
                <button type="button" className="btn small" onClick={openRefresh}>
                  <RefreshCw size={14} /> Refresh membership
                </button>
                <p className="ed-hint">See what your rules would add or remove before anything changes.</p>
              </div>
            )}
            {!edit && !byHand && d.mode === "frozen" && !d.pinned && <p className="ed-hint">The {copy.plural} matching your rules when you save become the pile. Nothing changes later.</p>}
            {!edit && !byHand && d.pinned && (
              <p className="ed-hint">
                Pinned to {plural(d.frozenIds.length, copy.singular, copy.plural)} you chose.{" "}
                <button type="button" className="lb-link" onClick={() => set({ pinned: false, mode: "live", frozenIds: [] })}>
                  Use rules instead
                </button>
              </p>
            )}
          </Section>

          {!byHand && (
          <Section id="ed-manual" title="Manual adjustments" hint={`Add ${copy.plural} the rules miss, or leave some out. Click covers in the preview to omit them.`}>
            <div className="ed-add">
              <label className="search">
                <Search size={16} />
                <input className="input" aria-label={`Add ${copy.aOne} from your library`} placeholder={`Add ${copy.aOne}`} value={addQ} onChange={(e) => setAddQ(e.target.value)} />
              </label>
              {addMatches.length > 0 && (
                <ul className="ed-add-list">
                  {addMatches.map((b) => (
                    <li key={b.id}>
                      <Cover image={b.image} title={itemTitle(b)} width={32} />
                      <span className="ed-row-t">
                        {itemTitle(b)}
                        <em>{itemSubtitle(b)[0]}</em>
                      </span>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => (set({ include: [...d.include, b.id], omit: d.omit.filter((i) => i !== b.id) }), setAddQ(""))}
                      >
                        <Plus size={14} /> Add
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {addQ.trim().length >= 2 && addMatches.length === 0 && <p className="ed-hint">No other {copy.plural} match “{addQ.trim()}”.</p>}
            </div>
            {d.include.length > 0 && (
              <div className="ed-sub">
                <h3>Added by hand · {d.include.length}</h3>
                <div className="ed-chips">
                  {d.include.map((id) => (
                    <BookChip key={id} book={byId.get(id)} label={`${copy.One} ${id}`} verb="Remove" onRemove={() => set({ include: d.include.filter((i) => i !== id) })} />
                  ))}
                </div>
              </div>
            )}
            {d.omit.length > 0 && (
              <div className="ed-sub">
                <h3>Left out · {d.omit.length}</h3>
                <div className="ed-chips">
                  {d.omit.map((id) => (
                    <BookChip key={id} book={byId.get(id)} label={`${copy.One} ${id}`} verb="Put back" onRemove={() => set({ omit: d.omit.filter((i) => i !== id) })} />
                  ))}
                </div>
              </div>
            )}
          </Section>
          )}

          <Section
            id="ed-start"
            title="Starting point"
            hint={edit ? "Fixed when the pile was made." : "A weak head start for the first rounds. Your judgments soon outweigh it, and the pile can move far away from it."}
          >
            {edit ? (
              <p className="ed-readonly">{seedKind === "fresh" ? `Started fresh, with no opinion about any ${copy.singular}.` : seedKind === "ratings" ? `Started from your ${ratings}.` : `Learned from “${d.seed.kind === "shelf" ? d.seed.name : ""}”.`}</p>
            ) : (
              <div className="ed-choices stacked" role="radiogroup" aria-label="Starting point">
                <label className="ed-choice" data-on={seedKind === "fresh"}>
                  <input type="radio" name="seed" checked={seedKind === "fresh"} onChange={() => set({ seed: { kind: "fresh" } })} />
                  <b>Start fresh</b>
                  <span>Every {copy.singular} begins level. The first rounds teach it your taste.</span>
                </label>
                {unit !== "item" && (
                  <label className="ed-choice" data-on={seedKind === "ratings"}>
                    <input type="radio" name="seed" checked={seedKind === "ratings"} onChange={() => set({ seed: { kind: "ratings" } })} />
                    <b>Use my {ratings}</b>
                    <span>A weak head start from your ratings. Judgments move {copy.plural} away from it.</span>
                  </label>
                )}
                <label className="ed-choice" data-on={seedKind === "shelf"} data-disabled={otherShelves.length === 0 && seedKind !== "shelf"}>
                  <input
                    type="radio"
                    name="seed"
                    checked={seedKind === "shelf"}
                    disabled={otherShelves.length === 0 && seedKind !== "shelf"}
                    onChange={() => otherShelves[0] && set({ seed: { kind: "shelf", shelfId: otherShelves[0].id, name: otherShelves[0].name } })}
                  />
                  <b>Learn from another pile</b>
                  <span>{otherShelves.length || seedKind === "shelf" ? "Copies a weak head start from that pile's ranking. It can move away from it." : `Make another pile of ${copy.plural} first.`}</span>
                </label>
                {d.seed.kind === "shelf" && (
                  <select
                    className="select ed-seed-select"
                    aria-label="Pile to learn from"
                    value={d.seed.shelfId}
                    onChange={(e) => {
                      const s = kindShelves.find((x) => x.id === e.target.value);
                      if (s) set({ seed: { kind: "shelf", shelfId: s.id, name: s.name } });
                    }}
                  >
                    {!kindShelves.some((s) => d.seed.kind === "shelf" && s.id === d.seed.shelfId) && <option value={d.seed.shelfId}>{d.seed.name}</option>}
                    {kindShelves.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </Section>

          {saveError && !(byHand && panel === "items") && (
            <p className="ed-error big" role="alert">
              {saveError}
            </p>
          )}
        </div>

        {!byHand && (
          <aside className="ed-side" aria-label="Preview">
            <Preview {...previewProps} />
          </aside>
        )}
      </div>

      <div className="ed-bar" hidden={nativeControls}>
        <div className="ed-bar-count" aria-live="polite">
          <b className="num">{n.toLocaleString()}</b>
          <span>
            {copy.noun(n)} · {plural(m, "competitor")}
            {n === 0 && loaded && !byHand ? " · saves as an empty pile" : ""}
          </span>
        </div>
        <div className="ed-bar-actions">
          {!byHand && (
            <button type="button" className="btn ed-bar-preview" onClick={() => setPreviewOpen(true)}>
              <Eye size={16} /> Preview {copy.plural}
            </button>
          )}
          <Link className="btn quiet ed-bar-cancel" href={edit ? `/s/${p.shelfId}` : "/"}>
            Cancel
          </Link>
          <button type="button" className="btn brass ed-bar-save" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : edit ? "Save changes" : "Create pile"}
          </button>
        </div>
      </div>

      {previewOpen && (
        <Dialog open onClose={closePreview} label={`Preview ${copy.plural}`} wide>
          <h2>Preview</h2>
          <Preview {...previewProps} dialog />
          <div className="dialog-actions">
            <button className="btn" onClick={closePreview}>
              Done
            </button>
          </div>
        </Dialog>
      )}

      {diff && (
        <Dialog open onClose={closeDiff} label="Refresh membership" wide>
          <h2>Refresh membership</h2>
          <p className="muted" style={{ margin: "4px 0 16px" }}>
            {diff.added.length + diff.removed.length === 0 ? `Your rules pick the same ${copy.plural} this pile already has.` : "Here is what your rules would change. Nothing is applied until you save the pile."}
          </p>
          <div className="ed-diff">
            <div>
              <h3 className="add">+ Added · {diff.added.length}</h3>
              <ul>
                {diff.added.slice(0, 60).map((b) => (
                  <li key={b.id}>{itemTitle(b)}</li>
                ))}
                {diff.added.length > 60 && <li className="faint">and {diff.added.length - 60} more</li>}
              </ul>
            </div>
            <div>
              <h3 className="rem">− Removed · {diff.removed.length}</h3>
              <ul>
                {diff.removed.slice(0, 60).map((b) => (
                  <li key={b.id}>{itemTitle(b)}</li>
                ))}
                {diff.removed.length > 60 && <li className="faint">and {diff.removed.length - 60} more</li>}
              </ul>
            </div>
          </div>
          {diff.gone > 0 && <p className="ed-hint">{plural(diff.gone, `frozen ${copy.singular} is`, `frozen ${copy.plural} are`)} no longer in your library and will be dropped.</p>}
          <div className="dialog-actions">
            <button className="btn quiet" onClick={closeDiff}>
              Cancel
            </button>
            <button
              className="btn brass"
              onClick={() => {
                set({ frozenIds: diff.ids });
                setDiff(null);
                toast("Membership refreshed. Save to keep it.");
              }}
            >
              Apply to the pile
            </button>
          </div>
        </Dialog>
      )}

      {qDialog !== null && (
        <Dialog open onClose={closeQ} label="Change the question">
          <h2>Change the question?</h2>
          <p className="muted" style={{ margin: "8px 0 0" }}>
            This pile already has judgments for “{qDialog}”.
          </p>
          <p className="faint" style={{ margin: "8px 0 0", fontSize: 14 }}>
            Keep them if the new wording asks the same thing. If it asks something different, start a new pile with this setup and the old ranking stays as it is.
          </p>
          <div className="dialog-actions">
            <button className="btn quiet" onClick={closeQ} disabled={saving}>
              Cancel
            </button>
            <button className="btn" disabled={saving} onClick={() => void startNew()}>
              Start a new pile
            </button>
            <button
              className="btn brass"
              disabled={saving}
              onClick={() => {
                setQDialog(null);
                void save(true);
              }}
            >
              Keep judgments
            </button>
          </div>
        </Dialog>
      )}

      {deleteOpen && (
        <Dialog open onClose={closeDelete} label="Delete pile">
          <h2>Delete “{orig?.name ?? d.name}”?</h2>
          <p className="muted" style={{ margin: "8px 0 0" }}>
            Its judgments and ranking are deleted for good.{isBook ? " If you shared it, the public link stops working too." : ""}
          </p>
          <div className="dialog-actions">
            <button className="btn quiet" onClick={closeDelete}>
              Cancel
            </button>
            <button className="btn danger" disabled={deleting} onClick={() => void remove()}>
              <Trash2 size={14} /> {deleting ? "Deleting…" : "Delete pile"}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
