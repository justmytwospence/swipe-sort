"use client";
import { ArrowLeft, ArrowRight, MoreHorizontal, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { Entity, EntityKey, Prompt, Tier } from "@/domain/types";
import { TIERS } from "@/domain/types";
import type { ShelfSnapshot } from "@/client/store";
import { haptic } from "@/client/native";
import { handednessOf, useMe } from "@/client/library";
import { attachSwipe } from "./controls";
import { EntityCover } from "./Cover";
import { isGroup, useCopy, type UiCopy } from "./copy";
import { Dialog, Menu, shortcutAllowed, useItemMenu, useToast, type ItemMenuHandlers, type MenuItem } from "./primitives";
import "./play.css";

export type PlayProps = {
  snap: ShelfSnapshot;
  shelfName: string;
  question: string;
  onExit: () => void;
  onChoose: (r: "a" | "b" | "tie") => void;
  onSkip: () => void;
  onSkipSide: (key: EntityKey, other: EntityKey) => void;
  onExclude: (key: EntityKey) => void;
  /** Set (or clear) one item's tier without answering the matchup. */
  onTier: (key: EntityKey, tier: Tier | null) => void;
  onUndo: () => void;
  onAnother: () => void;
  onEdit: () => void;
  onRestoreView: () => void;
  onPalette: () => void;
  onHelp: () => void;
};

const goalLabel = (s: ShelfSnapshot, shelfName: string, copy: UiCopy) => {
  const r = s.round!;
  if (r.goal === "top") return `Finding your top ${r.topN}`;
  if (r.goal === "focus" && r.focus) return `Placing ${s.entities.get(r.focus)?.name ?? copy.aOne}`;
  if (r.compareTier) return `Comparing tier ${r.compareTier}`;
  return shelfName;
};

/** "by Author" for books; the first secondary line otherwise. */
const byLine = (e: Entity, copy: UiCopy) => (copy.isBook ? ` by ${e.authors[0] ?? "unknown"}` : e.authors[0] ? `, ${e.authors[0]}` : "");

export function Play(p: PlayProps) {
  const { snap } = p;
  const round = snap.round!;
  const prompt = round.prompt;
  const toast = useToast();
  const copy = useCopy(snap);
  const hand = handednessOf(useMe());
  const [lean, setLean] = useState<{ dx: number; progress: number } | null>(null);
  const [leaving, setLeaving] = useState<{ prompt: Prompt; pick: "a" | "b" | "tie" | "skip" } | null>(null);
  const [excludeMode, setExcludeMode] = useState(false);
  /** The pair's details, or one item's. */
  const [details, setDetails] = useState<"pair" | EntityKey | null>(null);
  const [tiering, setTiering] = useState<EntityKey | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const swipe = useRef<ReturnType<typeof attachSwipe> | null>(null);
  const shown = prompt ?? leaving?.prompt ?? null;
  const a = shown ? snap.entities.get(shown.a) : undefined;
  const b = shown ? snap.entities.get(shown.b) : undefined;

  const animateOut = useCallback(
    (pick: "a" | "b" | "tie" | "skip") => {
      if (!prompt) return;
      setLeaving({ prompt, pick });
      setTimeout(() => setLeaving((l) => (l?.prompt === prompt ? null : l)), 280);
    },
    [prompt],
  );

  const choose = useCallback(
    (r: "a" | "b" | "tie") => {
      if (!prompt || leaving) return;
      haptic("select");
      animateOut(r);
      p.onChoose(r);
    },
    [prompt, leaving, animateOut, p],
  );
  const undo = useCallback(() => {
    haptic("impact");
    p.onUndo();
  }, [p]);
  const skip = useCallback(() => {
    if (!prompt || leaving) return;
    animateOut("skip");
    p.onSkip();
  }, [prompt, leaving, animateOut, p]);
  // Item actions name the item, not a side, so a menu opened over one pair can't act on the next.
  const inPrompt = useCallback((key: EntityKey) => !!prompt && (prompt.a === key || prompt.b === key), [prompt]);
  const skipItem = useCallback(
    (key: EntityKey) => {
      if (!prompt || leaving || !inPrompt(key)) return;
      animateOut("skip");
      p.onSkipSide(key, key === prompt.a ? prompt.b : prompt.a);
      toast(`Skipping ${snap.entities.get(key)?.name} for this round`);
    },
    [prompt, leaving, inPrompt, animateOut, p, toast, snap.entities],
  );
  const excludeItem = useCallback(
    (key: EntityKey) => {
      if (!inPrompt(key)) return;
      p.onExclude(key);
      toast(`Excluded ${snap.entities.get(key)?.name}`, { label: "Undo", run: p.onUndo });
    },
    [inPrompt, p, toast, snap.entities],
  );
  const skipSide = useCallback((side: "a" | "b") => prompt && skipItem(side === "a" ? prompt.a : prompt.b), [prompt, skipItem]);
  const exclude = useCallback((side: "a" | "b") => prompt && excludeItem(side === "a" ? prompt.a : prompt.b), [prompt, excludeItem]);
  const setTier = useCallback(
    (key: EntityKey, tier: Tier | null) => {
      setTiering(null);
      if (!snap.entities.has(key) || (snap.state.tiers.get(key) ?? null) === tier) return;
      haptic("select");
      p.onTier(key, tier);
      toast(tier ? `${snap.entities.get(key)?.name} is in tier ${tier}` : `${snap.entities.get(key)?.name} has no tier`, { label: "Undo", run: p.onUndo });
    },
    [snap.entities, snap.state.tiers, p, toast],
  );
  const scoped = !!round.compareTier;
  const itemActions = (key: EntityKey): MenuItem[] => {
    const side = prompt?.a === key ? "a" : "b";
    return [
      { label: `Skip this ${copy.singular} for this round`, hint: side === "a" ? "⇧←" : "⇧→", onSelect: () => skipItem(key) },
      { label: "Details", hint: "I", onSelect: () => setDetails(key) },
      ...(scoped ? [] : [{ label: "Set tier…", onSelect: () => inPrompt(key) && setTiering(key) }]),
      "sep" as const,
      { label: "Exclude from this pile", hint: "E", onSelect: () => excludeItem(key), danger: true },
    ];
  };
  const itemMenu = useItemMenu<EntityKey>(itemActions, {
    longPress: true,
    onOpen: () => {
      swipe.current?.abort();
      setLean(null);
    },
  });

  // Swipe surface. Attached once per mount of the surface: re-attaching on every render (the handlers
  // change whenever the parent re-renders, e.g. a save finishing) would drop a gesture in progress.
  const chooseRef = useRef(choose);
  useEffect(() => {
    chooseRef.current = choose;
  });
  const hasSurface = !round.recap && (!!shown || snap.thinking);
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    swipe.current = attachSwipe(el, {
      onMove: (dx, progress) => setLean({ dx, progress }),
      onCommit: (side) => {
        setLean(null);
        chooseRef.current(side === "left" ? "a" : "b");
      },
      onCancel: () => setLean(null),
    });
    return () => swipe.current?.dispose();
  }, [hasSurface]);

  // Keyboard
  useEffect(() => {
    let excludeTimer: ReturnType<typeof setTimeout> | null = null;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        p.onPalette();
        return;
      }
      if (e.key === "Escape") {
        if (swipe.current?.cancel()) return e.preventDefault();
        if (excludeMode) return setExcludeMode(false);
        if (document.querySelector(".scrim, .menu")) return;
        p.onExit();
        return;
      }
      if (!shortcutAllowed(e)) return;
      const t = e.target as HTMLElement;
      if ((e.key === " " || e.key === "Enter") && t.closest("button, a")) return; // native activation
      if (excludeMode && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        setExcludeMode(false);
        exclude(e.key === "ArrowLeft" ? "a" : "b");
        return;
      }
      switch (e.key) {
        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) skipSide("a");
          else choose("a");
          break;
        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) skipSide("b");
          else choose("b");
          break;
        case "=":
          e.preventDefault();
          choose("tie");
          break;
        case " ":
          e.preventDefault();
          skip();
          break;
        case "z":
        case "Z":
          e.preventDefault();
          undo();
          break;
        case "i":
        case "I":
          if (prompt) setDetails((d) => (d ? null : "pair"));
          break;
        case "e":
        case "E":
          if (!prompt) break;
          setExcludeMode(true);
          if (excludeTimer) clearTimeout(excludeTimer);
          excludeTimer = setTimeout(() => setExcludeMode(false), 4000);
          break;
        case "?":
          p.onHelp();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (excludeTimer) clearTimeout(excludeTimer);
    };
  }, [choose, skip, skipSide, undo, exclude, excludeMode, prompt, p]);

  const leanSide = lean ? (lean.dx < 0 ? "a" : "b") : null;
  // Flat feedback: the leaned-towards side gets an outline, the other side dims. No throw or scale.
  const style = (side: "a" | "b"): CSSProperties => {
    // Dim only while the outgoing prompt is still on screen; a challenger that arrives early is never dimmed.
    if (leaving && shown === leaving.prompt) return { opacity: leaving.pick === side ? 1 : 0.35 };
    if (!lean || leanSide === side) return {};
    return { opacity: 1 - lean.progress * 0.5 };
  };
  const saveProblem = snap.status === "offline" ? "Waiting for connection" : snap.status === "conflict" ? "Changed elsewhere" : snap.status === "error" ? "Not saved" : null;
  const progress = Math.min(round.count + (round.recap ? 0 : 1), 10);

  return (
    <div className="play">
      <header className="play-top handed" data-hand={hand}>
        <button className="btn quiet icon play-close" onClick={p.onExit} aria-label="Back to pile (Escape)" title="Back to pile (Esc)">
          <X size={20} />
        </button>
        <div className="play-where">
          <span className="play-shelf">{goalLabel(snap, p.shelfName, copy)}</span>
          <span className="play-progress num">{round.recap ? "10 of 10" : `${progress} of 10`}</span>
          <span className="play-bar" aria-hidden>
            <i style={{ width: `${(round.recap ? 1 : round.count / 10) * 100}%` }} />
          </span>
        </div>
        <div className="play-top-r">
          {saveProblem && (
            <span className="save-state" data-s={snap.status} role="status">
              {saveProblem}
            </span>
          )}
          <button className="btn quiet icon" onClick={undo} disabled={!snap.canUndo} aria-label="Undo (Z)" title="Undo (Z)">
            <Undo2 size={18} />
          </button>
          <button className="btn quiet icon" onClick={p.onHelp} aria-label="Keyboard shortcuts (?)" title="Keyboard shortcuts (?)">
            ?
          </button>
        </div>
      </header>

      {round.recap ? (
        <Recap snap={snap} onAnother={p.onAnother} onExit={p.onExit} exitLabel={round.compareTier ? "Back to tiers" : "See pile"} />
      ) : !shown && !snap.thinking ? (
        <Exhausted snap={snap} copy={copy} onEdit={p.onEdit} onRestore={p.onRestoreView} onExit={p.onExit} />
      ) : (
        <>
          <h1 className="play-q">{p.question}</h1>
          <div className={`play-surface ${lean ? "leaning" : ""}`} ref={surface}>
            {a && b && shown ? (
              <>
                <Candidate key={`a:${a.key}`} copy={copy} entity={a} side="a" style={style("a")} onPick={() => !swipe.current?.consumedClick() && choose("a")} items={itemActions(a.key)} menu={itemMenu.bind(a.key)} highlight={leanSide === "a" ? lean!.progress : 0} excludeMode={excludeMode} />
                <Candidate key={`b:${b.key}`} copy={copy} entity={b} side="b" style={style("b")} onPick={() => !swipe.current?.consumedClick() && choose("b")} items={itemActions(b.key)} menu={itemMenu.bind(b.key)} highlight={leanSide === "b" ? lean!.progress : 0} excludeMode={excludeMode} />
              </>
            ) : (
              <div className="play-wait faint">Choosing the next pair…</div>
            )}
          </div>
          <div className="play-actions" data-no-swipe>
            <button className="act" onClick={() => choose("tie")} disabled={!prompt} aria-keyshortcuts="=">
              Tie <kbd>=</kbd>
            </button>
            <button className="act" onClick={skip} disabled={!prompt} aria-keyshortcuts="Space">
              Skip <kbd>space</kbd>
            </button>
          </div>
          {excludeMode && (
            <div className="play-mode" role="status">
              Exclude which {copy.singular}? <kbd>←</kbd> or <kbd>→</kbd> · <kbd>esc</kbd> to cancel
            </div>
          )}
        </>
      )}
      {itemMenu.element}
      {tiering && snap.entities.get(tiering) && (
        <Dialog open onClose={() => setTiering(null)} label={`Tier for ${snap.entities.get(tiering)!.name}`}>
          <h2 className="tier-pick-title">{snap.entities.get(tiering)!.name}</h2>
          <p className="faint">Sets its tier without answering this matchup.</p>
          <div className="tier-pick" role="group" aria-label="Tier">
            {TIERS.map((t) => (
              <button key={t} type="button" className={`tier-pick-key t-${t}`} aria-pressed={snap.state.tiers.get(tiering) === t} onClick={() => setTier(tiering, t)}>
                {t}
              </button>
            ))}
          </div>
          <div className="dialog-actions">
            {snap.state.tiers.has(tiering) && (
              <button className="btn" onClick={() => setTier(tiering, null)}>
                No tier
              </button>
            )}
            <button className="btn" onClick={() => setTiering(null)}>
              Cancel
            </button>
          </div>
        </Dialog>
      )}
      {details && a && b && (
        <Dialog open onClose={() => setDetails(null)} label={details === "pair" ? `About these ${copy.plural}` : `About ${snap.entities.get(details)?.name ?? copy.aOne}`} wide={details === "pair"}>
          <div className="pair-details">
            {(details === "pair" ? [a, b] : [a, b].filter((e) => e.key === details)).map((e) => (
              <div key={e.key}>
                <EntityCover entity={e} width={90} />
                <h3>{e.name}</h3>
                <p className="muted">{e.authors.join(", ")}</p>
                {isGroup(e) && <p className="faint">{e.bookIds.length} books grouped together</p>}
              </div>
            ))}
          </div>
          <p className="faint">Ranks stay hidden while you choose.</p>
          <div className="dialog-actions">
            <button className="btn" onClick={() => setDetails(null)}>
              Back to choosing
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Candidate(p: { copy: UiCopy; entity: Entity; side: "a" | "b"; style: CSSProperties; onPick: () => void; items: MenuItem[]; menu: ItemMenuHandlers; highlight: number; excludeMode: boolean }) {
  const e = p.entity;
  return (
    <div className={`cand ${p.side} ${p.excludeMode ? "excluding" : ""} ${p.highlight > 0.15 ? "lean" : ""}`} style={p.style}>
      <div className="cand-box">
        <button className="cand-pick" {...p.menu} onClick={p.onPick} aria-keyshortcuts={p.side === "a" ? "ArrowLeft" : "ArrowRight"} aria-label={`${e.name}${byLine(e, p.copy)}${isGroup(e) ? `, ${e.bookIds.length} books` : ""}`}>
          <span className="cand-art">
            <span className="cand-cover">
              <EntityCover key={e.key} entity={e} eager />
            </span>
          </span>
          <span className="cand-cap">
            <span className="cand-title serif">{e.name}</span>
            <span className="cand-by">
              {e.authors.slice(0, 2).join(", ")}
              {isGroup(e) ? ` · ${e.bookIds.length} books` : ""}
            </span>
            <span className="cand-hint" aria-hidden>
              {p.side === "a" ? <ArrowLeft size={14} /> : <ArrowRight size={14} />}
            </span>
          </span>
        </button>
        <div className="cand-more" data-no-swipe>
          <Menu
            align={p.side === "a" ? "left" : "right"}
            trigger={(t) => (
              <button className="btn quiet small icon" {...t} aria-label={`More for ${e.name}`}>
                <MoreHorizontal size={18} />
              </button>
            )}
            items={p.items}
          />
        </div>
      </div>
    </div>
  );
}

function Recap({ snap, onAnother, onExit, exitLabel }: { snap: ShelfSnapshot; onAnother: () => void; onExit: () => void; exitLabel: string }) {
  const r = snap.round!.recap!;
  const top = (snap.projection?.order ?? []).slice(0, 5).map((k) => snap.entities.get(k)).filter(Boolean) as Entity[];
  useEffect(() => haptic("success"), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shortcutAllowed(e)) return;
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") {
        if ((e.target as HTMLElement).closest("button, a")) return;
        e.preventDefault();
        onAnother();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onAnother]);
  return (
    <div className="recap">
      <div className="eyebrow">Round complete</div>
      <h1>
        {r.choices} choice{r.choices === 1 ? "" : "s"}
        {r.moved ? (
          <>
            , <em>{r.moved}</em> moved{snap.round?.compareTier ? " in the pile" : ""}
          </>
        ) : null}
      </h1>
      <p className="muted num">
        {r.skips ? `${r.skips} skipped · ` : ""}
        {snap.projection?.unplaced.length ? `${snap.projection.unplaced.length} still to place` : `${snap.projection?.order.length ?? 0} ranked`}
      </p>
      {top.length > 0 && (
        <div className="recap-top">
          {top.map((e, i) => (
            <div key={e.key} style={{ "--i": i } as CSSProperties}>
              <EntityCover entity={e} />
              <span className="num">{i + 1}</span>
            </div>
          ))}
        </div>
      )}
      <div className="recap-actions">
        <button className="btn brass" onClick={onAnother} autoFocus>
          Another 10 <kbd>enter</kbd>
        </button>
        <button className="btn" onClick={onExit}>
          {exitLabel}
        </button>
      </div>
    </div>
  );
}

function Exhausted({ snap, copy, onEdit, onRestore, onExit }: { snap: ShelfSnapshot; copy: UiCopy; onEdit: () => void; onRestore: () => void; onExit: () => void }) {
  const few = snap.active.length < 2;
  const tier = snap.round?.compareTier;
  return (
    <div className="recap">
      <h1>{few ? `Add at least two ${copy.plural} to compare.` : tier ? `No more pairs in ${tier}.` : "No more pairs this round."}</h1>
      <div className="recap-actions">
        {few ? (
          <>
            <button className="btn brass" onClick={onEdit}>
              Edit pile
            </button>
            {snap.state.excluded.size > 0 && (
              <button className="btn" onClick={onRestore}>
                Restore {copy.plural}
              </button>
            )}
          </>
        ) : null}
        <button className="btn" onClick={onExit}>
          {tier ? "Back to tiers" : "See pile"}
        </button>
      </div>
    </div>
  );
}
