"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Pencil, Play as PlayIcon, Search, Share2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { TierValue, type Action, type EntityKey, type RoundRequest, type Tier } from "@/domain/types";
import { sourceOf, sourceSpec } from "@/domain/registry";
import { useShelf, type ShelfSnapshot } from "@/client/store";
import { useMe } from "@/client/library";
import { reloadShelves, useShelves } from "@/client/shelves";
import { ApiError } from "@/client/api";
import { platform } from "@/client/native";
import { Shell } from "./Shell";
import { Ranking } from "./Ranking";
import { Inspector } from "./Inspector";
import { Play } from "./Play";
import { QuickTier, Tiers } from "./Tiers";
import { Insights, parseChart, type ChartId } from "./Insights";
import { ShareDialog } from "./Share";
import { MakeTemplateDialog } from "./MakeTemplate";
import { EntityCover } from "./Cover";
import { UnitCredit } from "./UnitCredit";
import { useCopy, type UiCopy } from "./copy";
import { Dialog, Menu, shortcutAllowed, useToast } from "./primitives";
import { isDragActive } from "./dragState";
import "./workspace.css";

type View = "ranking" | "tiers" | "insights" | "excluded" | "play" | "quick";
const VIEWS: View[] = ["ranking", "tiers", "insights", "excluded"];

export function ShelfPage({ id }: { id: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get("view");
  const view: View = raw && ["ranking", "tiers", "insights", "excluded", "play", "quick"].includes(raw) ? (raw as View) : "ranking";
  // `?view=play&tier=A` sorts within A. A tier that doesn't exist goes to the board, not to a session outside it.
  const rawTier = view === "play" ? params.get("tier") : null;
  const tier = TierValue.safeParse(rawTier);
  const shown: View = rawTier != null && !tier.success ? "tiers" : view;
  const immersive = shown === "play" || shown === "quick";
  const clearShare = () => {
    const rest = new URLSearchParams(params);
    rest.delete("share");
    router.replace(`/s/${id}${rest.size ? `?${rest}` : ""}`, { scroll: false });
  };
  return (
    <Shell immersive={immersive}>
      <Workspace id={id} view={shown} within={tier.success ? tier.data : null} chart={parseChart(params.get("chart"))} shareRequested={!immersive && params.get("share") === "1"} clearShare={clearShare} />
    </Shell>
  );
}

const noop = () => () => {};

function Workspace({ id, view, within, chart, shareRequested, clearShare }: { id: string; view: View; within: Tier | null; chart: ChartId; shareRequested: boolean; clearShare: () => void }) {
  const s = useShelf(id);
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const router = useRouter();
  const me = useMe();
  const toast = useToast();
  const [inspect, setInspect] = useState<EntityKey | null>(null);
  const [selected, setSelected] = useState<EntityKey[]>([]);
  const [tierMode, setTierMode] = useState<"mine" | "suggested">("mine");
  const [topOpen, setTopOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The tier just sorted: the board shows what the comparisons say about its order. */
  const [sorted, setSorted] = useState<Tier | null>(null);
  const copy = useCopy(s);
  const openShare = useCallback(() => setShareOpen(true), []);
  // `?share=1` opens the dialog once the pile is here, once per visit. A browser then drops the
  // parameter, so a reload or Back doesn't reopen it; the app keeps it, because its Share sheet is
  // this page and nothing else.
  const loaded = !!(s.payload && s.projection && s.round);
  const shareHandled = useRef(false);
  useEffect(() => {
    if (!shareRequested) shareHandled.current = false;
    else if (loaded && !shareHandled.current) {
      shareHandled.current = true;
      setShareOpen(true);
      if (platform() === "web") clearShare();
    }
  }, [shareRequested, loaded, clearShare]);

  const setView = useCallback((v: View, t?: Tier) => router.replace(`/s/${id}${v === "ranking" ? "" : `?view=${v}${t ? `&tier=${t}` : ""}`}`, { scroll: false }), [router, id]);
  // Each chart is its own history entry, so back and forward step between charts.
  const setChart = useCallback((c: ChartId) => router.push(`/s/${id}?view=insights&chart=${c}`, { scroll: false }), [router, id]);
  const dispatch = useCallback((a: Action) => s.store.dispatch(a), [s.store]);

  const start = useCallback(
    async (req: RoundRequest, to: View = "play") => {
      setBusy(true);
      try {
        await s.store.startRound(req);
        setInspect(null);
        setView(to, req.compareTier);
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "Couldn't start. Check your connection.");
      } finally {
        setBusy(false);
      }
    },
    [s.store, setView, toast],
  );
  const continueRanking = useCallback(() => start({ goal: "continue", fresh: true }), [start]);
  const quick = useCallback(() => start({ goal: "quick", fresh: true }, "quick"), [start]);
  const compare = useCallback((k: EntityKey) => start({ goal: "focus", focus: k, fresh: true }), [start]);
  const compareTier = useCallback((t: Tier) => start({ goal: "continue", compareTier: t, fresh: true }), [start]);
  const undo = useCallback(() => {
    if (!s.store.dispatch({ t: "undo" }, view === "play" && within ? { within } : {})) toast("Nothing to undo");
  }, [s.store, view, within, toast]);

  const place = useCallback(
    (keys: EntityKey[], position: number) => {
      if (!keys.length) return;
      dispatch({ t: "place", keys, position });
      setSelected([]);
      toast(`Placed at #${position} · comparisons can still adjust it`, { label: "Undo", run: undo });
    },
    [dispatch, toast, undo],
  );
  const tier = useCallback(
    (keys: EntityKey[], t: Tier | null, before: EntityKey | null = null) => {
      if (keys.length) dispatch({ t: "tier", keys, tier: t, before });
    },
    [dispatch],
  );
  const exclude = useCallback(
    (keys: EntityKey[]) => {
      if (!keys.length) return;
      dispatch({ t: "exclude", keys });
      setSelected([]);
      if (inspect && keys.includes(inspect)) setInspect(null);
      toast(`Excluded ${keys.length === 1 ? s.entities.get(keys[0])?.name ?? copy.count(1) : copy.count(keys.length)} from this pile`, { label: "Undo", run: undo });
    },
    [dispatch, inspect, toast, undo, s.entities, copy],
  );
  const restore = useCallback((keys: EntityKey[]) => keys.length && dispatch({ t: "restore", keys }), [dispatch]);

  // Shortcuts for the non-immersive workspace.
  useEffect(() => {
    if (view === "play" || view === "quick") return;
    const onKey = (e: KeyboardEvent) => {
      // A keyboard drag owns its keys: Escape cancels it (and has said so with preventDefault), and
      // the number, z and c keys must not switch views, undo or continue while a tile is in the air.
      if (e.defaultPrevented || isDragActive()) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (e.key === "Escape") {
        if (document.querySelector(".scrim, .menu")) return;
        if (inspect) setInspect(null);
        else if (selected.length) setSelected([]);
        return;
      }
      if (!shortcutAllowed(e)) return;
      const k = e.key.toLowerCase();
      if (k === "c" && !(view === "tiers" && tierMode === "suggested") && s.active.length >= 2) (e.preventDefault(), void continueRanking());
      else if (k === "z") (e.preventDefault(), undo());
      else if (k === "?") setHelpOpen(true);
      else if (k === "/") {
        const el = document.querySelector<HTMLInputElement>("[data-shelf-search]");
        if (el) (e.preventDefault(), el.focus());
      } else if (["1", "2", "3", "4"].includes(k)) setView(VIEWS[Number(k) - 1]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, tierMode, inspect, selected.length, continueRanking, undo, setView, s.active.length]);

  // The shelf loads in the browser only: render the skeleton on the server and on the first client pass.
  if (!mounted) return <WorkspaceSkeleton />;
  if (s.loadError)
    return (
      <div className="page">
        <div className="page-inner">
          <h1>{s.loadError}</h1>
          <Link className="btn" href="/">
            Back to piles
          </Link>
        </div>
      </div>
    );
  if (!s.payload || !s.projection || !s.round) return <WorkspaceSkeleton />;
  const shelf = s.payload.shelf;
  const shareDialog = (
    <ShareDialog
      unit={copy.unit}
      open={shareOpen}
      onClose={() => setShareOpen(false)}
      shelfId={id}
      shelfName={shelf.name}
      question={shelf.question}
      topN={s.projection.topN}
      publishing={me?.publishing ?? false}
      current={s.payload.share}
      onChanged={() => {
        void s.store.reload();
        void reloadShelves();
      }}
    />
  );

  // The app's Share sheet: only the dialog, and a way back into it, never a ranking behind it.
  if (shareRequested && platform() !== "web")
    return (
      <div className="page">
        <div className="page-inner">
          <h1>Share</h1>
          <button className="btn" onClick={openShare}>
            Open sharing
          </button>
        </div>
        {shareDialog}
      </div>
    );

  const leavePlay = () => {
    if (!within) return setView("ranking");
    setTierMode("mine");
    setSorted(s.round?.compareTier === within && s.round.choices > 0 ? within : null);
    setView("tiers");
  };
  // Only the session this page is for: the pile has one, and another device (or a tier, or Quick
  // tier) may have started its own since. An ordinary Compare starts over by itself, once.
  if (view === "play" && ((s.round.compareTier ?? null) !== within || s.round.goal === "quick"))
    return (
      <PlayStarter
        key={within ?? "all"}
        tier={within}
        members={within ? s.active.filter((k) => s.state.tiers.get(k) === within).length : s.active.length}
        noun={copy.plural}
        busy={busy}
        notice={<SetAside snap={s} />}
        onStart={() => void (within ? compareTier(within) : continueRanking())}
        onBack={leavePlay}
      />
    );
  if (view === "play") {
    const prompt = s.round.prompt;
    return (
      <>
        <Play
          snap={s}
          notice={<SetAside snap={s} />}
          shelfName={shelf.name}
          question={shelf.question}
          onExit={leavePlay}
          onChoose={(r) => prompt && dispatch({ t: "judge", a: prompt.a, b: prompt.b, r })}
          onSkip={() => prompt && dispatch({ t: "skip", a: prompt.a, b: prompt.b })}
          onSkipSide={(key, other) => dispatch({ t: "skipSide", key, other })}
          onExclude={(key) => dispatch({ t: "exclude", keys: [key] })}
          onTier={(key, t) => dispatch({ t: "tier", keys: [key], tier: t, before: null })}
          onUndo={undo}
          onEdit={() => router.push(`/s/${id}/edit`)}
          onRestoreView={() => setView("excluded")}
          onPalette={() => setPaletteOpen(true)}
          onHelp={() => setHelpOpen(true)}
        />
        <Palette open={paletteOpen} onClose={() => setPaletteOpen(false)} snap={s} id={id} setView={setView} onContinue={continueRanking} onTop={() => setTopOpen(true)} onQuick={quick} onCompare={compare} onInspect={setInspect} onUndo={undo} onShare={openShare} />
        <Help open={helpOpen} onClose={() => setHelpOpen(false)} copy={copy} />
      </>
    );
  }
  if (view === "quick") {
    if (s.round.goal !== "quick") {
      return <QuickStarter onStart={quick} onBack={() => setView("tiers")} />;
    }
    return (
      <QuickTier
        snap={s}
        onTier={(k, t) => dispatch({ t: "tier", keys: [k], tier: t, before: null })}
        onSkip={() => void s.store.quickSkip()}
        onUndo={undo}
        onDone={() => {
          setTierMode("mine");
          setView("tiers");
        }}
      />
    );
  }

  const excludedCount = [...s.state.excluded].filter((k) => s.entities.has(k)).length;
  const est = s.projection;

  return (
    <div className="workspace">
      <SetAside snap={s} />
      <header className="ws-head">
        <div className="ws-title">
          <ShelfSwitcher id={id} name={shelf.name} />
          <p className="ws-question" title={shelf.question}>
            {shelf.question}
          </p>
        </div>
        <p className="ws-status num">
          <span>
            {est.order.length} of {s.active.length} ranked
          </span>
          <span className="save-state" data-s={s.status}>
            {s.status === "saving" ? "Saving" : s.status === "offline" ? "Waiting for connection" : s.status === "conflict" ? "Changed elsewhere" : s.status === "error" ? "Not saved" : "Saved"}
          </span>
        </p>
        <div className="ws-icons">
          <button className="btn quiet icon" onClick={undo} disabled={!s.canUndo} aria-label="Undo (Z)" title="Undo (Z)">
            <Undo2 size={18} />
          </button>
          <Link className="btn quiet icon" href={`/s/${id}/edit`} aria-label="Edit pile" title="Edit pile">
            <Pencil size={17} />
          </Link>
          <button className="btn quiet icon" onClick={openShare} aria-label="Share" title="Share">
            <Share2 size={17} />
          </button>
        </div>
        <div className="split">
          <button className="btn primary" onClick={() => void continueRanking()} disabled={busy || s.active.length < 2} title="Compare (C)">
            <PlayIcon size={15} fill="currentColor" /> Compare
          </button>
          <Menu
            align="right"
            trigger={(t) => (
              <button className="btn primary split-more" {...t} aria-label="More ways to rank" disabled={busy}>
                <ChevronDown size={16} />
              </button>
            )}
            items={[
              { label: "Continue ranking", hint: "C", onSelect: () => void continueRanking(), disabled: s.active.length < 2 },
              { label: `Find my top ${est.topN}…`, onSelect: () => setTopOpen(true), disabled: s.active.length < 3 },
              { label: "Quick tier", onSelect: () => void quick(), disabled: !s.active.length },
              ...(est.unplaced.length ? [{ label: `Place new ${copy.plural} (${est.unplaced.length})`, onSelect: () => void compare(est.unplaced[0]) }] : []),
              "sep" as const,
              { label: "Make template…", onSelect: () => setTemplateOpen(true) },
              { label: "Command palette", hint: "⌘K", onSelect: () => setPaletteOpen(true) },
              { label: "Keyboard shortcuts", hint: "?", onSelect: () => setHelpOpen(true) },
            ]}
          />
        </div>
      </header>
      <nav className="ws-views" aria-label="Pile views">
        {(
          [
            ["ranking", "Ranking"],
            ["tiers", "Tiers"],
            ["insights", "Insights"],
            ["excluded", "Excluded"],
          ] as [View, string][]
        ).map(([v, label], i) => (
          <button key={v} aria-pressed={view === v} onClick={() => setView(v)} title={`${label} (${i + 1})`}>
            {label}
            {v === "excluded" && excludedCount > 0 && <span className="ws-count num"> {excludedCount}</span>}
          </button>
        ))}
      </nav>
      <div className={`ws-body ${inspect ? "with-inspector" : ""}`}>
        <div className="ws-view">
          {view === "ranking" && (
            <Ranking snap={s} selected={selected} setSelected={setSelected} onInspect={setInspect} onPlace={place} onTier={tier} onExclude={exclude} onRankUnplaced={() => void compare(est.unplaced[0])} />
          )}
          {view === "tiers" && (
            <Tiers
              snap={s}
              mode={tierMode}
              setMode={setTierMode}
              reviewPaused={!!inspect}
              selected={selected}
              setSelected={setSelected}
              onTier={tier}
              onAccept={(groups) => {
                for (const g of groups) tier(g.keys, g.tier);
                const n = groups.reduce((a, g) => a + g.keys.length, 0);
                toast(`Accepted ${n} suggestion${n === 1 ? "" : "s"}`);
              }}
              onInspect={setInspect}
              onCompareTier={(t) => void compareTier(t)}
              sorted={sorted}
              onSortedDone={() => setSorted(null)}
              onQuick={() => void quick()}
            />
          )}
          {view === "insights" && <Insights snap={s} chart={chart} onChartChange={setChart} onInspect={setInspect} onCompare={(k) => void compare(k)} onStart={(g) => (g === "continue" ? void continueRanking() : g === "quick" ? void quick() : setTopOpen(true))} />}
          {view === "excluded" && <Excluded snap={s} copy={copy} onRestore={restore} onInspect={setInspect} />}
        </div>
        {inspect && s.entities.has(inspect) && (
          <Inspector snap={s} entityKey={inspect} onClose={() => setInspect(null)} onCompare={(k) => void compare(k)} onPlace={place} onTier={tier} onExclude={exclude} onRestore={restore} onInspect={setInspect} />
        )}
      </div>

      <UnitCredit units={[copy.unit]} />
      <TopDialog open={topOpen} onClose={() => setTopOpen(false)} initial={est.topN} max={Math.max(1, s.active.length - 1)} onStart={(n) => (setTopOpen(false), void start({ goal: "top", topN: n, fresh: true }))} />
      <Palette open={paletteOpen} onClose={() => setPaletteOpen(false)} snap={s} id={id} setView={setView} onContinue={continueRanking} onTop={() => setTopOpen(true)} onQuick={quick} onCompare={compare} onInspect={setInspect} onUndo={undo} onShare={openShare} onTemplate={() => setTemplateOpen(true)} />
      <Help open={helpOpen} onClose={() => setHelpOpen(false)} copy={copy} />
      {shareDialog}
      <MakeTemplateDialog open={templateOpen} onClose={() => setTemplateOpen(false)} shelfId={id} unit={copy.unit} publishing={me?.publishing ?? false} />
    </div>
  );
}

function ShelfSwitcher({ id, name }: { id: string; name: string }) {
  const { shelves } = useShelves();
  const router = useRouter();
  return (
    <Menu
      trigger={(t) => (
        <button className="ws-name" {...t}>
          <span>{name}</span> <ChevronDown size={18} />
        </button>
      )}
      items={[
        ...(shelves ?? []).filter((x) => x.id !== id).slice(0, 14).map((x) => ({ label: x.name, hint: `${x.size}`, onSelect: () => router.push(`/s/${x.id}`) })),
        "sep" as const,
        { label: "All piles", onSelect: () => router.push("/") },
        { label: "New pile…", onSelect: () => router.push("/new") },
      ]}
    />
  );
}

function Excluded({ snap, copy, onRestore, onInspect }: { snap: ShelfSnapshot; copy: UiCopy; onRestore: (k: EntityKey[]) => void; onInspect: (k: EntityKey) => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<EntityKey[]>([]);
  const keys = [...snap.state.excluded].filter((k) => snap.entities.has(k));
  const shown = keys.filter((k) => snap.entities.get(k)!.name.toLowerCase().includes(q.toLowerCase()));
  const suspended = snap.payload?.suspended.length ?? 0;
  const unavailable = snap.payload?.unavailable.length ?? 0;
  return (
    <div className="view-scroll">
      <div className="excluded">
        <p className="muted">
          Excluded {copy.plural} stay out of this pile&rsquo;s comparisons, ranking and tiers. Restoring {copy.aOne} brings back its comparisons in this pile. Other piles are not affected.
        </p>
        {keys.length > 0 ? (
          <>
            <div className="excluded-tools">
              <label className="search small">
                <Search size={15} />
                <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search excluded" aria-label={`Search excluded ${copy.plural}`} data-shelf-search />
              </label>
              {sel.length > 0 && (
                <button className="btn small primary" onClick={() => (onRestore(sel), setSel([]))}>
                  Restore {sel.length}
                </button>
              )}
              <button className="btn small" onClick={() => onRestore(keys)}>
                Restore all
              </button>
            </div>
            <ul className="excluded-list">
              {shown.map((k) => {
                const e = snap.entities.get(k)!;
                return (
                  <li key={k}>
                    <input type="checkbox" checked={sel.includes(k)} onChange={() => setSel(sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k])} aria-label={`Select ${e.name}`} />
                    <button className="row-book" onClick={() => onInspect(k)}>
                      <EntityCover entity={e} width={34} />
                      <span className="row-text">
                        <b>{e.name}</b>
                        <i>{e.authors[0]}</i>
                      </span>
                    </button>
                    <button className="btn small" onClick={() => onRestore([k])}>
                      Restore
                    </button>
                  </li>
                );
              })}
            </ul>
            {shown.length === 0 && (
              <div className="empty-list">
                <p className="empty-title">No matching {copy.plural}</p>
                <button className="btn small" onClick={() => setQ("")}>
                  Clear search
                </button>
              </div>
            )}
          </>
        ) : (
          <p className="empty-note">Nothing excluded.</p>
        )}
        {(suspended > 0 || unavailable > 0) && (
          <p className="faint">
            {suspended ? `${suspended} earlier ${suspended === 1 ? "entry is" : "entries are"} no longer in this pile because of its rules or grouping; their history is kept. ` : ""}
            {unavailable
              ? `${copy.count(unavailable)} ${unavailable === 1 ? "is" : "are"} no longer in your ${copy.isBook ? "Hardcover library" : copy.unit === "item" ? "imported file" : `${sourceSpec(sourceOf(copy.unit)).label} library`}.`
              : ""}
          </p>
        )}
      </div>
    </div>
  );
}

function TopDialog({ open, onClose, initial, max, onStart }: { open: boolean; onClose: () => void; initial: number; max: number; onStart: (n: number) => void }) {
  const [n, setN] = useState(String(initial));
  useEffect(() => setN(String(initial)), [initial, open]);
  return (
    <Dialog open={open} onClose={onClose} label="Find my top N">
      <h2>Find my top…</h2>
      <p className="muted">Focus comparisons near the cutoff.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onStart(Math.max(1, Math.min(max, Math.round(Number(n) || initial))));
        }}
      >
        <label className="field">
          <span>How many (1–{max})</span>
          <input className="input" type="number" min={1} max={max} value={n} onChange={(e) => setN(e.target.value)} autoFocus inputMode="numeric" />
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="btn brass" type="submit">
            Start
          </button>
        </div>
      </form>
    </Dialog>
  );
}

type PaletteItem = { label: string; group: string; hint?: string; run: () => void };

function Palette(p: {
  open: boolean;
  onClose: () => void;
  snap: ShelfSnapshot;
  id: string;
  setView: (v: View) => void;
  onContinue: () => void;
  onTop: () => void;
  onQuick: () => void;
  onCompare: (k: EntityKey) => void;
  onInspect: (k: EntityKey) => void;
  onUndo: () => void;
  onShare?: () => void;
  onTemplate?: () => void;
}) {
  const router = useRouter();
  const { shelves } = useShelves();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (p.open) (setQ(""), setActive(0));
  }, [p.open]);
  const copy = useCopy(p.snap);
  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      { group: "Rank", label: "Continue ranking", hint: "C", run: p.onContinue },
      { group: "Rank", label: "Find my top N…", run: p.onTop },
      { group: "Rank", label: "Quick tier", run: p.onQuick },
      { group: "Rank", label: "Undo", hint: "Z", run: p.onUndo },
      { group: "View", label: "Ranking", hint: "1", run: () => p.setView("ranking") },
      { group: "View", label: "Tiers", hint: "2", run: () => p.setView("tiers") },
      { group: "View", label: "Insights", hint: "3", run: () => p.setView("insights") },
      { group: "View", label: "Excluded", hint: "4", run: () => p.setView("excluded") },
      { group: "Pile", label: "Edit pile", run: () => router.push(`/s/${p.id}/edit`) },
      ...(p.onShare ? [{ group: "Pile", label: "Share…", run: p.onShare }] : []),
      ...(p.onTemplate ? [{ group: "Pile", label: "Make template…", run: p.onTemplate }] : []),
      { group: "Go", label: "All piles", run: () => router.push("/") },
      { group: "Go", label: "Library", run: () => router.push("/library") },
      { group: "Go", label: "New pile", run: () => router.push("/new") },
    ];
    for (const sh of shelves ?? []) if (sh.id !== p.id) base.push({ group: "Piles", label: sh.name, run: () => router.push(`/s/${sh.id}`) });
    if (q.trim().length >= 2)
      for (const k of p.snap.active) {
        const e = p.snap.entities.get(k)!;
        base.push({ group: copy.Many, label: `Compare ${e.name}`, run: () => p.onCompare(k) });
        base.push({ group: copy.Many, label: `Details: ${e.name}`, run: () => (p.setView("ranking"), p.onInspect(k)) });
      }
    const ql = q.trim().toLowerCase();
    return (ql ? base.filter((i) => i.label.toLowerCase().includes(ql)) : base).slice(0, 60);
  }, [p, q, shelves, router, copy]);
  const run = (i: PaletteItem) => {
    p.onClose();
    setTimeout(i.run, 0);
  };
  return (
    <Dialog open={p.open} onClose={p.onClose} label="Command palette">
      <input
        className="input palette-input"
        value={q}
        onChange={(e) => (setQ(e.target.value), setActive(0))}
        placeholder={`Type a command, pile or ${copy.singular}…`}
        autoFocus
        aria-label="Command"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.min(items.length - 1, a + 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
          else if (e.key === "Enter" && items[active]) (e.preventDefault(), run(items[active]));
        }}
      />
      <div className="palette-list" ref={list} role="listbox">
        {items.map((it, i) => (
          <button key={`${it.group}-${it.label}-${i}`} role="option" aria-selected={i === active} className="palette-item" onMouseEnter={() => setActive(i)} onClick={() => run(it)} ref={(el) => void (i === active && el?.scrollIntoView({ block: "nearest" }))}>
            <span className="faint palette-group">{it.group}</span>
            <span>{it.label}</span>
            {it.hint && <kbd>{it.hint}</kbd>}
          </button>
        ))}
        {!items.length && <p className="faint">No matches.</p>}
      </div>
    </Dialog>
  );
}

const shortcuts = (c: UiCopy): [string, string][] => [
  ["← / →", `Pick the left or right ${c.singular} (or swipe toward it)`],
  ["⇧← / ⇧→", `Skip one side this session (haven't ${c.finished} it)`],
  ["Space", "Skip this pair"],
  ["=", "Tie"],
  ["Z", "Undo"],
  ["I", "Details about the pair"],
  ["E then ← / →", `Exclude ${c.aOne} from this pile`],
  ["S A B C D F", `Quick tier: place the ${c.singular}. Suggested: assign and advance.`],
  ["← / → (Suggested)", "Previous / next item"],
  ["Enter (Suggested)", "Use suggestion and advance"],
  ["C", "Continue ranking outside Suggested tiers"],
  ["1 2 3 4", "Ranking, Tiers, Insights, Excluded"],
  ["/", "Search this pile"],
  ["⌘K / Ctrl K", "Command palette"],
  ["Esc", "Back / close / clear selection"],
];

function Help({ open, onClose, copy }: { open: boolean; onClose: () => void; copy: UiCopy }) {
  const SHORTCUTS = shortcuts(copy);
  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts">
      <h2>Shortcuts</h2>
      <dl className="shortcuts">
        {SHORTCUTS.map(([k, d]) => (
          <div key={k}>
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{d}</dd>
          </div>
        ))}
      </dl>
      <div className="dialog-actions">
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

/** Comparisons a conflict turned away: save the ones that still make sense, or let them go. */
function SetAside({ snap }: { snap: ShelfSnapshot & { store: ReturnType<typeof useShelf>["store"] } }) {
  if (!snap.staleCount) return null;
  const ready = snap.aside.filter((x) => x.ready);
  const name = (k: EntityKey) => snap.entities.get(k)?.name ?? "an item";
  const [only] = snap.aside;
  const said = snap.staleCount === 1 && only ? (only.r === "tie" ? `You called ${name(only.a)} and ${name(only.b)} a tie.` : `You chose ${name(only.r === "a" ? only.a : only.b)} over ${name(only.r === "a" ? only.b : only.a)}.`) : null;
  return (
    <div className="banner" role="alert">
      <span>
        {snap.aside.some((x) => x.within) ? "This pair changed. Review before continuing." : snap.message} {said}
        {!ready.length && ` ${snap.staleCount === 1 ? "It" : "They"} can't be saved any more, because of what changed.`}
      </span>
      <span className="spacer" />
      {ready.length > 0 && (
        <button className="btn small primary" onClick={() => snap.store.keepAside()}>
          {snap.staleCount === 1 ? "Save it" : `Save ${ready.length === snap.staleCount ? "them" : ready.length}`}
        </button>
      )}
      <button className="btn small" onClick={() => snap.store.dismissConflict()}>
        {ready.length ? "Discard" : "Got it"}
      </button>
    </div>
  );
}

/** Play when the pile's current session is another one. */
function PlayStarter(p: { tier: Tier | null; members: number; noun: string; busy: boolean; notice: React.ReactNode; onStart: () => void; onBack: () => void }) {
  const enough = p.members >= 2;
  const [auto] = useState(!p.tier && enough);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (!auto) return;
    p.onStart();
    setStarted(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const waiting = p.busy || (auto && !started);
  return (
    <div className="play-starter">
      {p.notice}
      <div className="recap">
        <h1>{p.tier ? `Sort within ${p.tier}` : "Compare"}</h1>
        <p className="faint">
          {waiting ? "Starting…" : !enough ? `Add at least two ${p.noun}${p.tier ? ` to ${p.tier}` : ""} to compare.` : `This pile's last session was a different one. Your choices are saved.${p.tier ? " These choices also affect the overall ranking." : ""}`}
        </p>
        <div className="recap-actions">
          <button className="btn brass" onClick={p.onStart} disabled={waiting || !enough}>
            {p.tier ? `Sort within ${p.tier}` : "Compare"}
          </button>
          <button className="btn" onClick={p.onBack}>
            {p.tier ? "Back to tiers" : "See pile"}
          </button>
        </div>
      </div>
    </div>
  );
}

function QuickStarter({ onStart, onBack }: { onStart: () => void; onBack: () => void }) {
  useEffect(() => {
    onStart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="recap">
      <p className="faint">Starting quick tier…</p>
      <button className="btn" onClick={onBack}>
        Back
      </button>
    </div>
  );
}

function WorkspaceSkeleton() {
  return (
    <div className="workspace" aria-busy>
      <header className="ws-head">
        <div className="ws-title">
          <div className="skel" style={{ width: 220, maxWidth: "100%", height: 28 }} />
          <div className="skel" style={{ width: 280, maxWidth: "100%", height: 16, marginTop: 8 }} />
        </div>
      </header>
      <div className="ws-body">
        <div className="ws-view">
          <div className="view-scroll">
            <div className="skel-list">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="skel-row">
                  <div className="skel" style={{ width: 36, height: 54 }} />
                  <div className="skel-text">
                    <div className="skel" style={{ width: `${40 + ((i * 17) % 35)}%`, height: 16 }} />
                    <div className="skel" style={{ width: `${20 + ((i * 11) % 20)}%`, height: 12 }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
