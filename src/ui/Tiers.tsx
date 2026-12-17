"use client";
import { DndContext, DragOverlay, PointerSensor, TouchSensor, pointerWithin, rectIntersection, useDraggable, useDroppable, useSensor, useSensors, type Collision, type CollisionDetection, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { Check, Maximize2, Minimize2, Undo2, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Entity, EntityKey, Tier } from "@/domain/types";
import { TIERS } from "@/domain/types";
import { TIER_THRESHOLDS } from "@/engine/model";
import type { ShelfSnapshot } from "@/client/store";
import { EntityCover } from "./Cover";
import { useCopy } from "./copy";
import { Menu, shortcutAllowed } from "./primitives";
import "./play.css";
import "./tiers.css";

export type TiersProps = {
  snap: ShelfSnapshot;
  mode: "mine" | "suggested";
  setMode: (m: "mine" | "suggested") => void;
  selected: EntityKey[];
  setSelected: (k: EntityKey[]) => void;
  onTier: (keys: EntityKey[], tier: Tier | null, before?: EntityKey | null) => void;
  onAccept: (groups: { tier: Tier; keys: EntityKey[] }[]) => void;
  onInspect: (k: EntityKey) => void;
  onQuick: () => void;
};

const vtName = (k: EntityKey) => `bk-${k.replace(/[^a-z0-9]/gi, "-")}`;

export function Tiers(p: TiersProps) {
  return <div className="tiers-view">{p.mode === "mine" ? <Board {...p} /> : <Suggested {...p} />}</div>;
}

// ------------------------------------------------------------------ My tiers

/** Mode switch and Quick tier, then whatever the active mode puts beside them. Rendered once per mode. */
function TierToolbar({ p, children }: { p: TiersProps; children?: React.ReactNode }) {
  const switchMode = (m: "mine" | "suggested") => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (doc.startViewTransition && !reduce) doc.startViewTransition(() => p.setMode(m));
    else p.setMode(m);
  };
  return (
    <div className="tiers-bar">
      <div className="seg" role="group" aria-label="Tier view">
        <button aria-pressed={p.mode === "mine"} onClick={() => switchMode("mine")}>
          My tiers
        </button>
        <button aria-pressed={p.mode === "suggested"} onClick={() => switchMode("suggested")}>
          Suggested
        </button>
      </div>
      {p.mode === "mine" ? (
        <button className="btn small" onClick={p.onQuick} disabled={!p.snap.active.length}>
          Quick tier
        </button>
      ) : null}
      {children ? <div className="tiers-tools">{children}</div> : null}
    </div>
  );
}

/** Whether a scroll region overflows, so only those lanes join the tab order. */
function useOverflow<T extends HTMLElement>(dep: string) {
  const ref = useRef<T>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOver(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [dep]);
  return [ref, over] as const;
}

/** A droppable can sit inside a scrolled or clipped region; it only counts where it is actually visible. */
function visibleAt(node: HTMLElement | null, x: number, y: number) {
  for (let el = node?.parentElement ?? null; el && !el.classList.contains("board-wrap"); el = el.parentElement) {
    const s = getComputedStyle(el);
    if (s.overflowX === "visible" && s.overflowY === "visible") continue;
    const r = el.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
  }
  return true;
}

/** Tiles win over the lane or tray that contains them, so a drop between books lands before the one under the pointer. */
const tileFirst: CollisionDetection = (args) => {
  const nodes = new Map(args.droppableContainers.map((c) => [String(c.id), c.node.current]));
  const pt = args.pointerCoordinates ?? { x: args.collisionRect.left + args.collisionRect.width / 2, y: args.collisionRect.top + args.collisionRect.height / 2 };
  const prefer = (hits: Collision[]) => {
    const seen = hits.filter((h) => visibleAt(nodes.get(String(h.id)) ?? null, pt.x, pt.y));
    const tiles = seen.filter((h) => String(h.id).startsWith("tile:"));
    return tiles.length ? tiles : seen;
  };
  const direct = args.pointerCoordinates ? prefer(pointerWithin(args)) : [];
  return direct.length ? direct : prefer(rectIntersection(args));
};

function Board(p: TiersProps) {
  const { snap } = p;
  const copy = useCopy(snap);
  const [expanded, setExpanded] = useState(false);
  const [ghostW, setGhostW] = useState(48);
  const hint = useId();
  const active = useMemo(() => new Set(snap.active), [snap.active]);
  const rows = useMemo(() => {
    const r: Record<string, EntityKey[]> = Object.fromEntries(TIERS.map((t) => [t, []]));
    for (const k of snap.state.tierOrder) {
      const t = snap.state.tiers.get(k);
      if (t && active.has(k)) r[t].push(k);
    }
    return r;
  }, [snap.state.tierOrder, snap.state.tiers, active]);
  const untiered = useMemo(() => {
    const order = [...(snap.projection?.order ?? []), ...(snap.projection?.unplaced ?? [])];
    return order.filter((k) => active.has(k) && !snap.state.tiers.has(k));
  }, [snap.projection, snap.state.tiers, active]);
  const total = TIERS.reduce((n, t) => n + rows[t].length, 0) + untiered.length;

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 8 } }));
  const [dragging, setDragging] = useState<EntityKey | null>(null);
  const idsFor = (k: EntityKey) => (p.selected.includes(k) ? [...snap.state.tierOrder, ...untiered].filter((x) => p.selected.includes(x)) : [k]);
  const onStart = (e: DragStartEvent) => {
    setDragging(String(e.active.id));
    setGhostW(Math.round(e.active.rect.current.initial?.width ?? 48));
  };
  const onEnd = (e: DragEndEvent) => {
    setDragging(null);
    const over = e.over?.id ? String(e.over.id) : null;
    if (!over) return;
    const key = String(e.active.id);
    const ids = idsFor(key);
    if (over.startsWith("tile:")) {
      const target = over.slice(5);
      if (ids.includes(target)) return;
      const t = snap.state.tiers.get(target) ?? null;
      p.onTier(ids, t, t ? target : null);
    } else {
      const t = over === "row:none" ? null : (over.slice(4) as Tier);
      p.onTier(ids, t, null);
    }
  };
  const tileClick = (k: EntityKey, shift: boolean) => {
    if (shift || p.selected.length) p.setSelected(p.selected.includes(k) ? p.selected.filter((x) => x !== k) : [...p.selected, k]);
    else p.onInspect(k);
  };

  return (
    <DndContext sensors={sensors} collisionDetection={tileFirst} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => setDragging(null)}>
      <TierToolbar p={p}>
        {p.selected.length > 0 ? (
          <div className="sel-tools" role="group" aria-label="Selection">
            <b className="num">{p.selected.length} selected</b>
            <Menu
              trigger={(t) => (
                <button className="btn small" {...t}>
                  Move to…
                </button>
              )}
              items={[...TIERS.map((t) => ({ label: `${t} tier`, hint: t, onSelect: () => (p.onTier(p.selected, t), p.setSelected([])) })), "sep" as const, { label: "Unplaced", onSelect: () => (p.onTier(p.selected, null), p.setSelected([])) }]}
            />
            <button className="btn small quiet" onClick={() => p.setSelected([])}>
              Clear
            </button>
          </div>
        ) : (
          <>
            <span className="muted num">
              {total - untiered.length} of {total} tiered
            </span>
            <span className="tools-gap" />
            <button className="btn small quiet" onClick={() => setExpanded((x) => !x)} aria-pressed={expanded}>
              {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />} {expanded ? "Fit board" : "Larger covers"}
            </button>
          </>
        )}
      </TierToolbar>
      <div className="board-wrap" data-size={expanded ? "large" : "fit"}>
        <p id={hint} className="sr-only">
          Drag {copy.aOne} onto a tier to place it there, or onto {copy.aOne} to place it before that one. Drag it onto No tier yet to remove its tier.
        </p>
        <div className="board" role="list" aria-label="My tiers" aria-describedby={hint}>
          {TIERS.map((t) => (
            <TierRow key={t} tier={t} keys={rows[t]} noun={copy.plural} snap={snap} selected={p.selected} dragging={dragging} large={expanded} onTile={tileClick} />
          ))}
        </div>
        <UnplacedTray keys={untiered} noun={copy.plural} snap={snap} selected={p.selected} dragging={dragging} onTile={tileClick} />
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging && snap.entities.get(dragging) ? (
          <div style={{ width: ghostW }} className="tile-ghost">
            <EntityCover entity={snap.entities.get(dragging)!} />
            {idsFor(dragging).length > 1 && <span className="ghost-count">{idsFor(dragging).length}</span>}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

type LaneProps = { snap: ShelfSnapshot; selected: EntityKey[]; dragging: EntityKey | null; onTile: (k: EntityKey, shift: boolean) => void; /** "books", "movies"… */ noun: string };

function TierRow({ tier, keys, snap, selected, dragging, large, onTile, noun }: LaneProps & { tier: Tier; keys: EntityKey[]; large: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `row:${tier}` });
  const [tiles, over] = useOverflow<HTMLDivElement>(`${keys.length}:${large}`);
  const scroll = over ? ({ role: "region", tabIndex: 0, "aria-label": `${tier} tier covers, scrollable` } as const) : {};
  return (
    <div className={`tier-row ${isOver ? "over" : ""}`} ref={setNodeRef} role="listitem" aria-label={`${tier} tier, ${keys.length} ${noun}`}>
      <div className={`tier-tab t-${tier}`} aria-hidden>
        <b>{tier}</b>
        <span className="num">{keys.length}</span>
      </div>
      <div className="tier-tiles" ref={tiles} {...scroll}>
        {keys.map((k) => (
          <Tile key={k} entity={snap.entities.get(k)!} selected={selected.includes(k)} dimmed={dragging === k} onClick={(s) => onTile(k, s)} />
        ))}
      </div>
    </div>
  );
}

function UnplacedTray({ keys, snap, selected, dragging, onTile, noun }: LaneProps & { keys: EntityKey[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: "row:none" });
  const [tiles, over] = useOverflow<HTMLDivElement>(String(keys.length));
  const scroll = over ? ({ role: "region", tabIndex: 0, "aria-label": `${noun.charAt(0).toUpperCase()}${noun.slice(1)} with no tier, scrollable` } as const) : {};
  return (
    <section className={`untiered ${isOver ? "over" : ""}`} ref={setNodeRef} role="region" aria-label={`No tier yet, ${keys.length} ${noun}`}>
      <h2 className="untiered-head">
        No tier yet <span className="num">{keys.length}</span>
      </h2>
      <div className="tray-tiles" ref={tiles} {...scroll}>
        {keys.map((k) => (
          <Tile key={k} entity={snap.entities.get(k)!} selected={selected.includes(k)} dimmed={dragging === k} onClick={(s) => onTile(k, s)} />
        ))}
        {!keys.length && <span className="tier-empty">Everything has a tier.</span>}
      </div>
    </section>
  );
}

function Tile({ entity, selected, dimmed, onClick }: { entity: Entity; selected: boolean; dimmed: boolean; onClick: (shift: boolean) => void }) {
  const drag = useDraggable({ id: entity.key });
  const drop = useDroppable({ id: `tile:${entity.key}` });
  return (
    <button
      ref={(n) => {
        drag.setNodeRef(n);
        drop.setNodeRef(n);
      }}
      {...drag.listeners}
      {...drag.attributes}
      className={`tile ${selected ? "sel" : ""} ${dimmed ? "dim" : ""} ${drop.isOver ? "before" : ""}`}
      style={{ viewTransitionName: vtName(entity.key) } as CSSProperties}
      onClick={(e) => onClick(e.shiftKey)}
      aria-label={entity.authors[0] ? `${entity.name}, ${entity.authors[0]}` : entity.name}
      aria-pressed={selected}
      title={entity.name}
    >
      <EntityCover entity={entity} />
      {selected && (
        <span className="tile-check">
          <Check size={12} />
        </span>
      )}
    </button>
  );
}

// ------------------------------------------------------------------ Suggested

function Suggested(p: TiersProps) {
  const { snap } = p;
  const copy = useCopy(snap);
  const est = snap.projection?.estimates ?? {};
  const placed = (snap.projection?.order ?? []).filter((k) => snap.entities.has(k));
  const noEvidence = (snap.projection?.unplaced ?? []).length;
  const [picked, setPicked] = useState<EntityKey[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const W = 44, H = 66;
  const lo = Math.min(-2.6, ...placed.map((k) => est[k].mean - 0.3));
  const hi = Math.max(2.6, ...placed.map((k) => est[k].mean + 0.3));
  const pad = 24;
  const x = (v: number) => pad + ((hi - v) / (hi - lo)) * (width - 2 * pad); // S on the left
  // Beeswarm: place each cover in the first lane where it doesn't overlap.
  const layout = useMemo(() => {
    const lanes: number[][] = [];
    const out = new Map<EntityKey, { cx: number; lane: number }>();
    const sorted = placed.slice().sort((a, b) => est[b].mean - est[a].mean);
    for (const k of sorted) {
      const cx = x(est[k].mean);
      let lane = 0;
      while (lanes[lane]?.some((o) => Math.abs(o - cx) < W + 4)) lane++;
      (lanes[lane] ??= []).push(cx);
      out.set(k, { cx, lane });
    }
    return { out, lanes: lanes.length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placed.join(), width, lo, hi]);
  const bands = [hi, ...[...TIER_THRESHOLDS].reverse(), lo];
  const disagree = placed.filter((k) => est[k].suggested && est[k].suggested !== (snap.state.tiers.get(k) ?? null));
  const accept = (keys: EntityKey[]) => {
    const groups = new Map<Tier, EntityKey[]>();
    for (const k of keys) {
      const t = est[k]?.suggested;
      if (t) groups.set(t, [...(groups.get(t) ?? []), k]);
    }
    p.onAccept([...groups].map(([tier, ks]) => ({ tier, keys: ks })));
    setPicked([]);
  };
  const laneH = H + 18;

  return (
    <>
      <TierToolbar p={p} />
      <div className="suggested">
        <div className="board-tools">
          <span className="muted">
            Estimated strength, strongest on the left. Bars show the 90% range. {noEvidence ? `${noEvidence} ${copy.noun(noEvidence)} ${noEvidence === 1 ? "has" : "have"} no evidence yet and ${noEvidence === 1 ? "isn't" : "aren't"} shown.` : ""}
          </span>
          <span className="tools-gap" />
          {picked.length ? (
            <button className="btn small primary" onClick={() => accept(picked)}>
              Accept {picked.length} suggestion{picked.length === 1 ? "" : "s"}
            </button>
          ) : disagree.length ? (
            <button className="btn small" onClick={() => setPicked(disagree)}>
              Select all {disagree.length} differences
            </button>
          ) : null}
        </div>
        <div className="swarm-scroll" ref={wrap}>
          <div className="swarm" style={{ height: 40 + Math.max(1, layout.lanes) * laneH }}>
            {TIERS.map((t, i) => {
              const left = x(bands[i]), right = x(bands[i + 1]);
              return (
                <div key={t} className={`band band-${t}`} style={{ left, width: right - left }}>
                  <span className="band-letter">{t}</span>
                </div>
              );
            })}
            {placed.map((k) => {
              const pos = layout.out.get(k);
              if (!pos) return null;
              const e = snap.entities.get(k)!;
              const s = est[k];
              const mine = snap.state.tiers.get(k) ?? null;
              const diff = s.suggested && s.suggested !== mine;
              const span = 1.645 * s.sd;
              const isPicked = picked.includes(k);
              return (
                <div key={k} className="swarm-item" style={{ left: pos.cx - W / 2, top: 34 + pos.lane * laneH }}>
                  <span className="whisker" style={{ left: x(s.mean + span) - pos.cx + W / 2, width: x(s.mean - span) - x(s.mean + span) }} />
                  <button
                    className={`swarm-cover ${diff ? "diff" : ""} ${isPicked ? "sel" : ""} ${s.boundary ? "edge" : ""}`}
                    style={{ width: W, viewTransitionName: vtName(k) } as CSSProperties}
                    onClick={(ev) => (diff && (ev.shiftKey || picked.length) ? setPicked(isPicked ? picked.filter((x) => x !== k) : [...picked, k]) : p.onInspect(k))}
                    aria-label={`${e.name}: suggested ${s.suggested}${mine ? `, yours ${mine}` : ", no tier yet"}`}
                    title={`${e.name}\nSuggested ${s.suggested}${mine ? ` · yours ${mine}` : ""}`}
                  >
                    <EntityCover entity={e} />
                    {diff && (
                      <span className="diff-badge">
                        {mine ?? "–"}→{s.suggested}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        {disagree.length > 0 && (
          <div className="diff-list">
            <h3>Different from your tiers</h3>
            <ul>
              {disagree.slice(0, 50).map((k) => {
                const e = snap.entities.get(k)!;
                const mine = snap.state.tiers.get(k) ?? null;
                return (
                  <li key={k}>
                    <EntityCover entity={e} width={28} />
                    <button className="linkish" onClick={() => p.onInspect(k)}>
                      {e.name}
                    </button>
                    <span className={`tier-chip ${mine ? `t-${mine}` : "none"}`}>{mine ?? "–"}</span>→<span className={`tier-chip t-${est[k].suggested}`}>{est[k].suggested}</span>
                    <button className="btn small" onClick={() => accept([k])}>
                      Use {est[k].suggested}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Quick tier

export function QuickTier({ snap, onTier, onSkip, onUndo, onDone }: { snap: ShelfSnapshot; onTier: (k: EntityKey, t: Tier) => void; onSkip: () => void; onUndo: () => void; onDone: () => void }) {
  const r = snap.round!;
  const copy = useCopy(snap);
  const queue = r.quick.filter((k) => snap.entities.has(k) && !snap.state.excluded.has(k));
  const idx = Math.min(r.quickIndex, r.quick.length);
  const key = r.quick.slice(idx).find((k) => snap.entities.has(k) && !snap.state.excluded.has(k)) ?? null;
  const e = key ? snap.entities.get(key)! : null;
  const current = key ? snap.state.tiers.get(key) ?? null : null;
  const [flash, setFlash] = useState<Tier | null>(null);
  const done = queue.length - r.quick.slice(idx).filter((k) => snap.entities.has(k) && !snap.state.excluded.has(k)).length;

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") return onDone();
      if (!shortcutAllowed(ev)) return;
      const L = ev.key.toUpperCase();
      if (key && (TIERS as readonly string[]).includes(L)) {
        ev.preventDefault();
        setFlash(L as Tier);
        onTier(key, L as Tier);
      } else if (key && (ev.key === " " || ev.key === "ArrowRight") && !(ev.target as HTMLElement).closest("button")) {
        ev.preventDefault();
        onSkip();
      } else if (L === "Z") onUndo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, onTier, onSkip, onUndo, onDone]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 300);
    return () => clearTimeout(t);
  }, [flash]);

  return (
    <div className="play quick">
      <header className="play-top">
        <button className="btn quiet icon" onClick={onDone} aria-label="Done (Escape)" title="Done (Esc)">
          <X size={20} />
        </button>
        <div className="play-where">
          <span className="play-shelf">Quick tier</span>
          <span className="play-progress num">
            {Math.min(done + (key ? 1 : 0), queue.length)} of {queue.length}
          </span>
          <span className="play-bar" aria-hidden>
            <i style={{ width: `${queue.length ? (done / queue.length) * 100 : 100}%` }} />
          </span>
        </div>
        <div className="play-top-r">
          <button className="btn quiet icon" onClick={onUndo} disabled={!snap.canUndo} aria-label="Undo (Z)" title="Undo (Z)">
            <Undo2 size={18} />
          </button>
        </div>
      </header>
      {e ? (
        <>
          <div className="quick-book" key={key}>
            <div className="quick-cover">
              <EntityCover entity={e} eager />
            </div>
            <h1 className="serif">{e.name}</h1>
            <p className="muted">
              {e.authors.slice(0, 2).join(", ")} · {current ? `Tier ${current}` : "No tier yet"}
            </p>
          </div>
          <div className="quick-pad" role="group" aria-label="Choose a tier">
            {TIERS.map((t) => (
              <button key={t} className={`quick-key t-${t} ${flash === t ? "flash" : ""} ${current === t ? "current" : ""}`} onClick={() => (setFlash(t), onTier(key!, t))} aria-keyshortcuts={t}>
                <b>{t}</b>
                <kbd>{t.toLowerCase()}</kbd>
              </button>
            ))}
          </div>
          <div className="quick-actions">
            <button className="btn" onClick={onSkip}>
              Skip <kbd>space</kbd>
            </button>
            <button className="btn quiet" onClick={onDone}>
              Done
            </button>
          </div>
        </>
      ) : (
        <div className="recap">
          <h1>Quick tier complete</h1>
          <p className="muted">Every {copy.singular} in this round has a tier or was skipped.</p>
          <div className="recap-actions">
            <button className="btn brass" onClick={onDone} autoFocus>
              See the board
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
