"use client";
import { DndContext, DragOverlay, type Announcements, KeyboardSensor, MouseSensor, TouchSensor, pointerWithin, rectIntersection, useDraggable, useDroppable, useSensor, useSensors, type Collision, type CollisionDetection, type DragEndEvent, type DragStartEvent, type KeyboardCoordinateGetter } from "@dnd-kit/core";
import { ArrowLeftRight, Check, Maximize2, Minimize2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Entity, EntityKey, Tier } from "@/domain/types";
import { TIERS } from "@/domain/types";
import { tierByEstimate } from "@/domain/tierOrder";
import { TIER_THRESHOLDS } from "@/engine/model";
import type { ShelfSnapshot } from "@/client/store";
import { EntityCover, preloadCover } from "./Cover";
import { useCopy } from "./copy";
import { haptic } from "@/client/native";
import { handednessOf, useMe } from "@/client/library";
import { DRAG_INSTRUCTIONS, isDragActive, setDragActive } from "./dragState";
import { Dialog, Menu, shortcutAllowed, useItemMenu, useToast, type ItemMenuHandlers } from "./primitives";
import { useSizeClass } from "./adaptive";
import { moveReview, pruneReview, reviewKeys, type Review, type ReviewScope } from "./tierReview";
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
  /** Compare just the items in one tier (a round of pairs from that row). */
  onCompareTier?: (tier: Tier) => void;
  /** The tier you just came back from sorting. */
  sorted?: Tier | null;
  onSortedDone?: () => void;
  reviewPaused?: boolean;
};

/** The CSS gap between tiles in a lane (`.tier-tiles`, `.tray-tiles`), for the slot after the last tile. */
const TILE_GAP = 4;

/**
 * Keyboard drag on the board. Space picks a tile up; Left and Right step along a tier by one place,
 * Up and Down jump to the neighbouring tier (the "No tier yet" tray is the last stop); Space or Enter
 * drops it and Escape cancels. Enter is left alone until a drag starts, so it still opens a tile.
 *
 * Dropping on a tile places the dragged one before it, so a step moves the overlay to the tile that
 * gives the next place: Right puts it after the next tile (over the one beyond it, or past the last),
 * Left before the previous one. Positions come from the tiles' own rects, not from a fixed stride.
 */
const tierKeys: KeyboardCoordinateGetter = (event, { active, context: { collisionRect, droppableRects, droppableContainers }, currentCoordinates }) => {
  if (!collisionRect) return undefined;
  const { code } = event;
  if (code === "ArrowLeft" || code === "ArrowRight") {
    event.preventDefault();
    const tiles = droppableContainers.getEnabled().flatMap((c) => {
      const node = c.node.current;
      const rect = droppableRects.get(c.id);
      return node && rect && String(c.id).startsWith("tile:") ? [{ id: String(c.id).slice(5), node, rect }] : [];
    });
    const mx = collisionRect.left + collisionRect.width / 2;
    const my = collisionRect.top + collisionRect.height / 2;
    // Only the lane the overlay is in counts: after Down into an empty tier, Right has nowhere to go.
    const inLane = (t: { node: HTMLElement }) => {
      const r = t.node.parentElement?.getBoundingClientRect();
      return !!r && my >= r.top && my <= r.bottom;
    };
    const dist = (r: { left: number; top: number; width: number; height: number }) => Math.hypot(r.left + r.width / 2 - mx, r.top + r.height / 2 - my);
    const near = tiles.filter(inLane).reduce<(typeof tiles)[number] | null>((best, t) => (!best || dist(t.rect) < dist(best.rect) ? t : best), null);
    if (!near) return undefined;
    const lane = tiles.filter((t) => t.node.parentElement === near.node.parentElement).sort((a, b) => (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const len = lane.length;
    const at = lane.indexOf(near);
    // `slot` is where the overlay is: before tile `slot`, or the end of the lane when it is `len`.
    const slot = at === len - 1 && mx > near.rect.left + near.rect.width ? len : at;
    const own = lane.findIndex((t) => t.id === String(active));
    const from = own < 0 ? Infinity : own;
    // In "place" space the dragged tile is out of the lane: slots own and own + 1 both leave it where it was.
    const place = slot <= from ? slot : slot - 1;
    const next = Math.max(0, Math.min(len - (own < 0 ? 0 : 1), place + (code === "ArrowLeft" ? -1 : 1)));
    if (next === place) return { x: currentCoordinates.x, y: currentCoordinates.y };
    const to = next < from ? next : next + 1;
    let x: number;
    let y: number;
    if (to < len) {
      const r = lane[to].rect;
      [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    } else {
      const last = lane[len - 1].rect;
      const gap = len > 1 ? lane[len - 1].rect.left - (lane[len - 2].rect.left + lane[len - 2].rect.width) : TILE_GAP;
      [x, y] = [last.left + last.width + (gap > 0 ? gap : TILE_GAP) + collisionRect.width / 2, last.top + last.height / 2];
    }
    return { x: currentCoordinates.x + x - mx, y: currentCoordinates.y + y - my };
  }
  if (code !== "ArrowUp" && code !== "ArrowDown") return undefined;
  event.preventDefault();
  const mid = collisionRect.top + collisionRect.height / 2;
  const rows = droppableContainers
    .getEnabled()
    .filter((c) => String(c.id).startsWith("row:"))
    .flatMap((c) => {
      const r = droppableRects.get(c.id);
      return r ? [r.top + r.height / 2] : [];
    })
    .sort((a, b) => a - b);
  const next = code === "ArrowDown" ? rows.find((y) => y > mid + 4) : rows.reverse().find((y) => y < mid - 4);
  return next == null ? undefined : { x: currentCoordinates.x, y: currentCoordinates.y + (next - mid) };
};

const vtName = (k: EntityKey) => `bk-${k.replace(/[^a-z0-9]/gi, "-")}`;

export function Tiers(p: TiersProps) {
  return <div className="tiers-view">{p.mode === "mine" ? <Board {...p} /> : <Suggested key={p.snap.payload?.shelf.id ?? "loading"} {...p} />}</div>;
}

// ------------------------------------------------------------------ My tiers

/** Mode switch and Quick tier, then whatever the active mode puts beside them. Rendered once per mode. */
function TierToolbar({ p, children, hint }: { p: TiersProps; children?: React.ReactNode; hint?: string }) {
  const switchMode = (m: "mine" | "suggested") => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (doc.startViewTransition && !reduce) doc.startViewTransition(() => p.setMode(m));
    else p.setMode(m);
    if (m === "suggested") requestAnimationFrame(() => document.querySelector<HTMLElement>(".review-strip")?.focus());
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
        <button className="btn small primary" onClick={p.onQuick} disabled={!p.snap.active.length}>
          Quick tier
        </button>
      ) : null}
      {children ? <div className="tiers-tools">{children}</div> : null}
      {hint ? <p className="tiers-hint faint">{hint}</p> : null}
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
  const compact = useSizeClass() === "compact";
  /** The cover a tap on a phone is giving a tier. */
  const [placing, setPlacing] = useState<EntityKey | null>(null);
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

  // Mouse and touch apart: a pointer sensor would claim the finger first, and a swipe would become a drag.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: tierKeys, keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] } }),
  );
  const [dragging, setDragging] = useState<EntityKey | null>(null);
  const idsFor = (k: EntityKey) => (p.selected.includes(k) ? [...snap.state.tierOrder, ...untiered].filter((x) => p.selected.includes(x)) : [k]);
  useEffect(() => () => setDragActive(false), []);
  const nameOf = (k: EntityKey) => snap.entities.get(k)?.name ?? "item";
  const tierOf = (k: EntityKey) => snap.state.tiers.get(k) ?? null;
  const tierName = (t: Tier | null) => (t ? `tier ${t}` : "no tier");
  /** Where a drop on `over` lands, in words: "tier A, before Dune", "end of tier A", "no tier". */
  const describe = (key: EntityKey, over: string | null | undefined) => {
    if (!over) return null;
    if (over.startsWith("tile:")) {
      const target = over.slice(5);
      return target === key ? `its current place in ${tierName(tierOf(key))}` : `${tierName(tierOf(target))}, before ${nameOf(target)}`;
    }
    return over === "row:none" ? "no tier" : `end of ${tierName(over.slice(4) as Tier)}`;
  };
  const overSeen = useRef(false);
  const announcements: Announcements = {
    onDragStart: ({ active }) => ((overSeen.current = false), `Picked up ${nameOf(String(active.id))}, in ${tierName(tierOf(String(active.id)))}.`),
    onDragOver: ({ active, over }) => {
      // Picking a tile up puts it over itself: let "Picked up" be heard instead of repeating that.
      const first = !overSeen.current;
      overSeen.current = true;
      if (first && over && String(over.id) === `tile:${String(active.id)}`) return undefined;
      const at = describe(String(active.id), over ? String(over.id) : null);
      return at ? `${nameOf(String(active.id))}: ${at}.` : `${nameOf(String(active.id))} is not over a tier.`;
    },
    onDragEnd: ({ active, over }) => {
      const at = describe(String(active.id), over ? String(over.id) : null);
      return at ? `Dropped ${nameOf(String(active.id))}: ${at}.` : `Dropped ${nameOf(String(active.id))} outside the board. Nothing changed.`;
    },
    onDragCancel: ({ active }) => `Cancelled. ${nameOf(String(active.id))} stays in ${tierName(tierOf(String(active.id)))}.`,
  };
  const onStart = (e: DragStartEvent) => {
    haptic("impact");
    setDragActive(true);
    setDragging(String(e.active.id));
    setGhostW(Math.round(e.active.rect.current.initial?.width ?? 48));
  };
  const onCancel = () => {
    setDragActive(false);
    setDragging(null);
  };
  const onEnd = (e: DragEndEvent) => {
    onCancel();
    const over = e.over?.id ? String(e.over.id) : null;
    if (!over) return;
    const key = String(e.active.id);
    const ids = idsFor(key);
    haptic("select");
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
  // A tile's menu (right-click, or the context-menu key on a focused tile): the way to move it without
  // dragging. It acts on the selection when the tile is part of it.
  const itemMenu = useItemMenu<EntityKey>((k) => {
    const ids = p.selected.includes(k) ? p.selected : [k];
    const move = (t: Tier | null) => () => {
      haptic("select");
      p.onTier(ids, t);
      if (ids === p.selected) p.setSelected([]);
    };
    return [
      { label: "Details", onSelect: () => p.onInspect(k) },
      "sep",
      ...TIERS.map((t) => ({ label: `Move to ${t} tier`, onSelect: move(t) })),
      { label: "Move to no tier", onSelect: move(null) },
    ];
  });
  const tileClick = (k: EntityKey, shift: boolean) => {
    if (shift || p.selected.length) p.setSelected(p.selected.includes(k) ? p.selected.filter((x) => x !== k) : [...p.selected, k]);
    else if (compact) setPlacing(k);
    else p.onInspect(k);
  };
  const place = (k: EntityKey, t: Tier | null) => {
    setPlacing(null);
    if ((snap.state.tiers.get(k) ?? null) === t) return;
    haptic("select");
    p.onTier([k], t);
  };
  const toast = useToast();
  const compareTier = (t: Tier) => {
    if (rows[t].length >= 2) p.onCompareTier!(t);
    else toast(`Add at least two ${copy.plural} to ${t} to sort within it`);
  };
  // Back from sorting a tier: focus is where the session was started.
  useEffect(() => {
    if (p.sorted) document.querySelector<HTMLElement>(`.tier-tab[data-tier="${p.sorted}"]`)?.focus();
  }, [p.sorted]);
  const placingEntity = placing ? snap.entities.get(placing) : undefined;

  return (
    <DndContext sensors={sensors} collisionDetection={tileFirst} accessibility={{ announcements, screenReaderInstructions: DRAG_INSTRUCTIONS }} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={onCancel}>
      <TierToolbar p={p} hint={compact ? "Tap a cover to move it. Tap a letter to sort within that tier." : p.onCompareTier ? "Select a letter to sort within that tier." : undefined}>
        {p.selected.length > 0 ? (
          <div className="sel-tools" role="group" aria-label="Selection">
            <b className="num">{p.selected.length} selected</b>
            <Menu
              trigger={(t) => (
                <button className="btn small" {...t}>
                  Move to…
                </button>
              )}
              items={[...TIERS.map((t) => ({ label: `${t} tier`, hint: t, onSelect: () => (haptic("select"), p.onTier(p.selected, t), p.setSelected([])) })), "sep" as const, { label: "Unplaced", onSelect: () => (haptic("select"), p.onTier(p.selected, null), p.setSelected([])) }]}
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
      {p.sorted && snap.projection && (
        <SortedTier
          key={p.sorted}
          tier={p.sorted}
          row={rows[p.sorted]}
          ranked={tierByEstimate(rows[p.sorted], snap.projection)}
          nameOf={nameOf}
          onApply={(keys) => {
            p.onTier(keys, p.sorted!, null);
            haptic("select");
          }}
          onClose={() => p.onSortedDone?.()}
        />
      )}
      <div className="board-wrap" data-size={expanded ? "large" : "fit"}>
        <p id={hint} className="sr-only">
          Drag {copy.aOne} onto a tier to place it there, or onto {copy.aOne} to place it before that one. Drag it onto No tier yet to remove its tier.
        </p>
        <div className="board" role="list" aria-label="My tiers" aria-describedby={hint}>
          {TIERS.map((t) => (
            <TierRow key={t} tier={t} keys={rows[t]} noun={copy.plural} snap={snap} selected={p.selected} dragging={dragging} large={expanded} onTile={tileClick} menu={itemMenu.bind} onCompare={p.onCompareTier && compareTier} />
          ))}
        </div>
        <UnplacedTray keys={untiered} noun={copy.plural} snap={snap} selected={p.selected} dragging={dragging} onTile={tileClick} menu={itemMenu.bind} />
      </div>
      {itemMenu.element}
      {placing && placingEntity && (
        <Dialog open onClose={() => setPlacing(null)} label={`Tier for ${placingEntity.name}`}>
          <h2 className="tier-pick-title">{placingEntity.name}</h2>
          <div className="tier-pick" role="group" aria-label="Tier">
            {TIERS.map((t) => (
              <button key={t} type="button" className={`tier-pick-key t-${t}`} aria-pressed={snap.state.tiers.get(placing) === t} onClick={() => place(placing, t)}>
                {t}
              </button>
            ))}
          </div>
          <div className="dialog-actions">
            {snap.state.tiers.has(placing) && (
              <button className="btn" onClick={() => place(placing, null)}>
                No tier
              </button>
            )}
            <button className="btn" onClick={() => (setPlacing(null), p.onInspect(placing))}>
              Details
            </button>
            <button className="btn" onClick={() => setPlacing(null)}>
              Cancel
            </button>
          </div>
        </Dialog>
      )}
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

/** The largest tier one action can reorder (the server's limit on a tier change). */
const APPLY_MAX = 1000;

/** After sorting within a tier: its order by your comparisons, beside the one you gave it. Nothing moves until you say so. */
function SortedTier({ tier, row, ranked, nameOf, onApply, onClose }: { tier: Tier; row: EntityKey[]; ranked: EntityKey[]; nameOf: (k: EntityKey) => string; onApply: (keys: EntityKey[]) => void; onClose: () => void }) {
  const same = row.length === ranked.length && row.every((k, i) => k === ranked[i]);
  return (
    <section className="tier-sorted" aria-label={`${tier} tier by your comparisons`}>
      <div className="tier-sorted-head">
        <p role="status">{same ? `Row ${tier} matches your comparisons.` : `${tier} by your comparisons`}</p>
        <span className="tools-gap" />
        {!same && (
          <button className="btn small primary" onClick={() => onApply(ranked)} disabled={ranked.length > APPLY_MAX} title={ranked.length > APPLY_MAX ? `Rows of more than ${APPLY_MAX} can't be reordered at once` : undefined}>
            Apply to row
          </button>
        )}
        <button className="btn small quiet icon" onClick={onClose} aria-label={same ? "Done" : "Keep my order"} title={same ? "Done" : "Keep my order"}>
          <X size={16} />
        </button>
      </div>
      {!same && (
        <ol tabIndex={0} aria-label="Order by your comparisons">
          {ranked.map((k) => (
            <li key={k}>{nameOf(k)}</li>
          ))}
        </ol>
      )}
    </section>
  );
}

type LaneProps = { snap: ShelfSnapshot; selected: EntityKey[]; dragging: EntityKey | null; onTile: (k: EntityKey, shift: boolean) => void; menu: (k: EntityKey) => ItemMenuHandlers; /** "books", "movies"… */ noun: string };

function TierRow({ tier, keys, snap, selected, dragging, large, onTile, menu, noun, onCompare }: LaneProps & { tier: Tier; keys: EntityKey[]; large: boolean; onCompare?: (t: Tier) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `row:${tier}` });
  const [tiles, over] = useOverflow<HTMLDivElement>(`${keys.length}:${large}`);
  const scroll = over ? ({ role: "region", tabIndex: 0, "aria-label": `${tier} tier covers, scrollable` } as const) : {};
  return (
    <div className={`tier-row ${isOver ? "over" : ""}`} ref={setNodeRef} role="listitem" aria-label={`${tier} tier, ${keys.length} ${noun}`}>
      {onCompare ? (
        <button type="button" data-tier={tier} className={`tier-tab t-${tier}`} onClick={() => onCompare(tier)} aria-disabled={keys.length < 2 || undefined} aria-label={`Sort within ${tier}, ${keys.length} ${noun}`} title={keys.length < 2 ? `Add at least two ${noun} to ${tier} to sort within it` : `Sort within ${tier}`}>
          <b>{tier}</b>
          <span className="num">{keys.length}</span>
          {keys.length >= 2 && <ArrowLeftRight size={12} aria-hidden className="tier-tab-go" />}
        </button>
      ) : (
        <div className={`tier-tab t-${tier}`} aria-hidden>
          <b>{tier}</b>
          <span className="num">{keys.length}</span>
        </div>
      )}
      <div className="tier-tiles" ref={tiles} {...scroll}>
        {keys.map((k) => (
          <Tile key={k} entity={snap.entities.get(k)!} selected={selected.includes(k)} dimmed={dragging === k} onClick={(s) => onTile(k, s)} menu={menu(k)} />
        ))}
      </div>
    </div>
  );
}

function UnplacedTray({ keys, snap, selected, dragging, onTile, menu, noun }: LaneProps & { keys: EntityKey[] }) {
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
          <Tile key={k} entity={snap.entities.get(k)!} selected={selected.includes(k)} dimmed={dragging === k} onClick={(s) => onTile(k, s)} menu={menu(k)} />
        ))}
        {!keys.length && <span className="tier-empty">Everything has a tier.</span>}
      </div>
    </section>
  );
}

function Tile({ entity, selected, dimmed, onClick, menu }: { entity: Entity; selected: boolean; dimmed: boolean; onClick: (shift: boolean) => void; menu: ItemMenuHandlers }) {
  const drag = useDraggable({ id: entity.key });
  const drop = useDroppable({ id: `tile:${entity.key}` });
  const pointer = useRef("");
  return (
    <button
      ref={(n) => {
        drag.setNodeRef(n);
        drop.setNodeRef(n);
      }}
      {...drag.listeners}
      {...drag.attributes}
      onPointerDownCapture={(e) => {
        pointer.current = e.pointerType;
      }}
      onContextMenu={(e) => {
        // Android raises contextmenu at the end of a long press: that is the start of a touch drag (or just a
        // press), not a request for the menu, which a finger reaches through the selection bar instead.
        if (pointer.current === "touch" || (e.nativeEvent as PointerEvent).pointerType === "touch" || isDragActive()) return e.preventDefault();
        menu.onContextMenu(e);
      }}
      onKeyDown={(e) => {
        menu.onKeyDown(e);
        if (!e.defaultPrevented) drag.listeners?.onKeyDown?.(e);
      }}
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
  const active = new Set(snap.active);
  const placed = (snap.projection?.order ?? []).filter((k) => active.has(k) && snap.entities.has(k) && est[k]?.suggested);
  const ordered = placed.slice().sort((a, b) => est[b].mean - est[a].mean);
  const disagree = ordered.filter((k) => est[k].suggested !== (snap.state.tiers.get(k) ?? null));
  const noEvidence = (snap.projection?.unplaced ?? []).length;
  const [scope, setScope] = useState<ReviewScope>("differences");
  const [picked, setPicked] = useState<EntityKey[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [graded, setGraded] = useState<Set<EntityKey>>(() => new Set());
  const region = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const current = review?.keys[review.index] ?? null;
  const entity = current ? snap.entities.get(current) : null;
  const mine = current ? snap.state.tiers.get(current) ?? null : null;
  const suggestion = current ? est[current]?.suggested : null;

  const start = (nextScope: ReviewScope, picks: EntityKey[], retain?: EntityKey | null, excluded = new Set<EntityKey>()) => {
    const keys = reviewKeys(ordered, disagree, picks, nextScope).filter((k) => !excluded.has(k));
    setReview({ keys, index: retain && keys.includes(retain) ? keys.indexOf(retain) : 0 });
    setGraded(new Set());
  };
  const changePicks = (keys: EntityKey[]) => {
    setPicked(keys);
    start(scope, keys, keys.length ? current : null);
  };

  useEffect(() => {
    if (!review && placed.length) start(scope, picked);
    // Initialize once when the projection arrives, even for an empty pass.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.projection, review]);
  const available = snap.active.filter((k) => snap.entities.has(k));
  const availableSignature = available.slice().sort().join("|");
  useEffect(() => {
    setReview((r) => r ? pruneReview(r, new Set(available)) : r);
    setPicked((old) => old.filter((k) => available.includes(k)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableSignature]);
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
  const pad = 34;
  const x = (v: number) => pad + ((hi - v) / (hi - lo)) * Math.max(0, width - 2 * pad);
  const means = ordered.map((k) => `${k}:${est[k].mean}`).join("|");
  const layout = useMemo(() => {
    const lanes: number[][] = [];
    const out = new Map<EntityKey, { cx: number; lane: number }>();
    for (const k of ordered) {
      const cx = x(est[k].mean);
      let lane = 0;
      while (lanes[lane]?.some((o) => Math.abs(o - cx) < W + 4)) lane++;
      (lanes[lane] ??= []).push(cx);
      out.set(k, { cx, lane });
    }
    return { out, lanes: lanes.length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [means, width, lo, hi]);
  useLayoutEffect(() => {
    const pane = scroll.current;
    const container = pane && getComputedStyle(pane).overflowY === "visible" ? pane.parentElement : pane;
    const cover = pane?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!container || !cover) return;
    const a = container.getBoundingClientRect(), b = cover.getBoundingClientRect();
    if (b.top < a.top) container.scrollTop -= a.top - b.top + 8;
    else if (b.bottom > a.bottom) container.scrollTop += b.bottom - a.bottom + 8;
    if (b.left < a.left) container.scrollLeft -= a.left - b.left + 8;
    else if (b.right > a.right) container.scrollLeft += b.right - a.right + 8;
  }, [current, layout]);

  const decide = (key: EntityKey, tier: Tier, pointer = false) => {
    if ((snap.state.tiers.get(key) ?? null) !== tier) (haptic("select"), p.onTier([key], tier));
    setGraded((old) => new Set(old).add(key));
    if (key === current) setReview((r) => r ? moveReview(r, 1, true) : r);
    if (pointer) region.current?.focus();
  };
  const eligible = picked.filter((k) => disagree.includes(k) && !graded.has(k));
  const acceptBulk = () => {
    const groups = new Map<Tier, EntityKey[]>();
    for (const k of eligible) {
      const tier = est[k].suggested;
      if (tier) groups.set(tier, [...(groups.get(tier) ?? []), k]);
    }
    if (!groups.size) return;
    p.onAccept([...groups].map(([tier, keys]) => ({ tier, keys })));
    setPicked([]);
    start(scope, [], null, new Set(eligible));
    region.current?.focus();
  };
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (p.reviewPaused || ev.isComposing || !shortcutAllowed(ev, true)) return;
      if (ev.key === "Escape" && picked.length) {
        ev.preventDefault(); changePicks([]); return;
      }
      const arrow = ev.key === "ArrowLeft" || ev.key === "ArrowRight";
      if (arrow && !ev.shiftKey) {
        ev.preventDefault();
        setReview((r) => r ? moveReview(r, ev.key === "ArrowLeft" ? -1 : 1, false) : r);
        return;
      }
      if (!current || ev.repeat) return;
      const letter = ev.key.toUpperCase();
      if ((TIERS as readonly string[]).includes(letter) && (!ev.shiftKey || ev.key === letter)) {
        ev.preventDefault(); decide(current, letter as Tier);
      } else if (ev.key === "Enter" && !ev.shiftKey && suggestion && !(ev.target instanceof Element && ev.target.closest("button, a, [role=button]"))) {
        ev.preventDefault(); decide(current, suggestion);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const refocusAfterPointer = (detail: number) => {
    if (detail > 0) region.current?.focus({ preventScroll: true });
  };
  const bands = [hi, ...[...TIER_THRESHOLDS].reverse(), lo];
  const laneH = H + 18;
  const complete = !!review && review.keys.length > 0 && review.index >= review.keys.length;
  const status = entity && current ? `${review!.index + 1} of ${review!.keys.length}. ${entity.name}. Yours: ${mine ?? "—"}. Suggested: ${suggestion ?? "—"}.` : complete ? "Review complete. End of pass." : "";
  return (
    <>
      <TierToolbar p={p} />
      <div className="review-strip" ref={region} tabIndex={-1} role="region" aria-label="Suggested tier review">
        <div className="review-scope">
          {picked.length ? <><b>Selected · {picked.length}</b><button className="btn small" onClick={() => changePicks([])}>Clear selection</button></> : <>
            <button className="btn small" aria-pressed={scope === "differences"} onClick={(e) => { setScope("differences"); start("differences", []); refocusAfterPointer(e.detail); }}>Differences</button>
            <button className="btn small" aria-pressed={scope === "all"} onClick={(e) => { setScope("all"); start("all", []); refocusAfterPointer(e.detail); }}>All ranked</button>
          </>}
        </div>
        <div className="review-nav">
          <button className="btn small" aria-label="Previous item" aria-keyshortcuts="ArrowLeft" disabled={!review || review.index === 0} onClick={(e) => { setReview((r) => r ? moveReview(r, -1, false) : r); refocusAfterPointer(e.detail); }}>←</button>
          <span className="num">{review?.keys.length ? `${Math.min(review.index + 1, review.keys.length)} of ${review.keys.length}` : "0 of 0"}</span>
          <button className="btn small" aria-label="Next item" aria-keyshortcuts="ArrowRight" disabled={!review || review.index >= review.keys.length - 1} onClick={(e) => { setReview((r) => r ? moveReview(r, 1, false) : r); refocusAfterPointer(e.detail); }}>→</button>
        </div>
        {entity && current ? <>
          <div className="review-item">
            <EntityCover entity={entity} width={32} />
            <div><button className="linkish review-title" onClick={() => p.onInspect(current)}>{entity.name}</button>
              <div className="muted">{entity.authors.slice(0, 2).join(" · ")}</div>
              <div>Yours: {mine ?? "—"} · Suggested: {suggestion ?? "—"}</div></div>
          </div>
          <div className="review-actions" role="group" aria-label="Assign tier">
            <button className="btn small" aria-keyshortcuts="Enter" disabled={!suggestion} onClick={() => suggestion && decide(current, suggestion, true)}>Use {suggestion}</button>
            <div className="review-tiers">{TIERS.map((t) => <button key={t} className={`review-tier t-${t}`} aria-label={`Assign ${t} and advance`} aria-keyshortcuts={t} onClick={() => decide(current, t, true)}>{t}</button>)}</div>
          </div>
        </> : <div className="review-empty">{complete ? <>Review complete <button className="btn small" onClick={() => start(scope, picked)}>Review again</button></> : placed.length ? "No differences" : `Compare ${copy.plural} to get suggestions`}</div>}
        <span className="sr-only" aria-live="polite" aria-atomic="true">{status}</span>
      </div>
      <div className="suggested" ref={scroll}>
        <div className="board-tools">
          <span className="muted">Estimated strength, strongest on the left. Bars show the 90% range. {noEvidence ? `${noEvidence} ${copy.noun(noEvidence)} ${noEvidence === 1 ? "has" : "have"} no evidence yet and ${noEvidence === 1 ? "isn't" : "aren't"} shown.` : ""}</span>
          <span className="tools-gap" />
          {picked.length ? eligible.length > 0 && <button className="btn small primary" onClick={acceptBulk}>Accept {eligible.length} suggestion{eligible.length === 1 ? "" : "s"}</button> : disagree.length > 0 && <button className="btn small" onClick={() => changePicks(disagree)}>Select all {disagree.length} differences</button>}
        </div>
        <div className="swarm-scroll" ref={wrap}>
          <div className="swarm" style={{ height: 40 + Math.max(1, layout.lanes) * laneH }}>
            {TIERS.map((t, i) => {
              const left = x(bands[i]), right = x(bands[i + 1]);
              return <div key={t} className={`band band-${t}`} style={{ left, width: right - left }}><span className="band-letter">{t}</span></div>;
            })}
            {placed.map((k) => {
              const pos = layout.out.get(k);
              if (!pos) return null;
              const e = snap.entities.get(k)!;
              const s = est[k];
              const own = snap.state.tiers.get(k) ?? null;
              const diff = s.suggested && s.suggested !== own;
              const span = 1.645 * s.sd;
              const isPicked = picked.includes(k);
              return <div key={k} className={`swarm-item ${current === k ? "current" : ""}`} style={{ left: pos.cx - W / 2, top: 34 + pos.lane * laneH }}>
                <span className="whisker" style={{ left: x(s.mean + span) - pos.cx + W / 2, width: x(s.mean - span) - x(s.mean + span) }} />
                <button className={`swarm-cover ${diff ? "diff" : ""} ${isPicked ? "sel" : ""} ${s.boundary ? "edge" : ""}`} style={{ width: W, viewTransitionName: vtName(k) } as CSSProperties}
                  onClick={(ev) => {
                    if (diff && (ev.shiftKey || picked.length)) changePicks(isPicked ? picked.filter((v) => v !== k) : [...picked, k]);
                    else { if (review?.keys.includes(k)) setReview({ ...review, index: review.keys.indexOf(k) }); p.onInspect(k); }
                  }} aria-current={current === k ? "true" : undefined} aria-pressed={!!isPicked}
                  aria-label={`${e.name}: suggested ${s.suggested}${own ? `, yours ${own}` : ", no tier yet"}`}
                  title={`${e.name}\nSuggested ${s.suggested}${own ? ` · yours ${own}` : ""}`}>
                  <EntityCover entity={e} />
                  {diff && <span className="diff-badge">{own ?? "–"}→{s.suggested}</span>}
                </button>
              </div>;
            })}
          </div>
        </div>
        {disagree.length > 0 && <div className="diff-list"><h3>Different from your tiers</h3><ul>
          {disagree.slice(0, 50).map((k) => {
            const e = snap.entities.get(k)!;
            const own = snap.state.tiers.get(k) ?? null;
            return <li key={k} className={current === k ? "current" : ""}>
              <EntityCover entity={e} width={28} />
              <button className="linkish" onClick={() => p.onInspect(k)}>{e.name}</button>
              <span className={`tier-chip ${own ? `t-${own}` : "none"}`}>{own ?? "–"}</span>→<span className={`tier-chip t-${est[k].suggested}`}>{est[k].suggested}</span>
              <button className="btn small" onClick={() => { const t = est[k].suggested; if (t) decide(k, t, true); }}>Use {est[k].suggested}</button>
            </li>;
          })}
        </ul></div>}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Quick tier

export function QuickTier({ snap, onTier, onSkip, onUndo, onDone }: { snap: ShelfSnapshot; onTier: (k: EntityKey, t: Tier) => void; onSkip: () => void; onUndo: () => void; onDone: () => void }) {
  const hand = handednessOf(useMe());
  const r = snap.round!;
  const copy = useCopy(snap);
  const queue = r.quick.filter((k) => snap.entities.has(k) && !snap.state.excluded.has(k));
  const idx = Math.min(r.quickIndex, r.quick.length);
  const key = r.quick.slice(idx).find((k) => snap.entities.has(k) && !snap.state.excluded.has(k)) ?? null;
  const e = key ? snap.entities.get(key)! : null;
  const current = key ? snap.state.tiers.get(key) ?? null : null;
  // The next few covers start loading now, so each card arrives with its art.
  const upcoming = r.quick
    .slice(idx)
    .filter((k) => snap.entities.has(k) && !snap.state.excluded.has(k))
    .slice(1, 4)
    .map((k) => snap.entities.get(k)!.covers[0]?.url ?? "")
    .filter(Boolean)
    .join("\n");
  useEffect(() => {
    for (const url of upcoming.split("\n")) preloadCover(url);
  }, [upcoming]);
  const [flash, setFlash] = useState<Tier | null>(null);
  const undo = useCallback(() => {
    haptic("impact");
    onUndo();
  }, [onUndo]);
  const finished = key == null;
  useEffect(() => {
    if (finished) haptic("success");
  }, [finished]);
  const done = queue.length - r.quick.slice(idx).filter((k) => snap.entities.has(k) && !snap.state.excluded.has(k)).length;

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") return onDone();
      if (!shortcutAllowed(ev)) return;
      const L = ev.key.toUpperCase();
      if (key && (TIERS as readonly string[]).includes(L)) {
        ev.preventDefault();
        setFlash(L as Tier);
        haptic("select");
        onTier(key, L as Tier);
      } else if (key && (ev.key === " " || ev.key === "ArrowRight") && !(ev.target as HTMLElement).closest("button")) {
        ev.preventDefault();
        onSkip();
      } else if (L === "Z") undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, onTier, onSkip, undo, onDone]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 300);
    return () => clearTimeout(t);
  }, [flash]);

  return (
    <div className="play quick">
      <header className="play-top handed" data-hand={hand}>
        <button className="btn quiet icon play-close" onClick={onDone} aria-label="Done (Escape)" title="Done (Esc)">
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
          <button className="btn quiet icon" onClick={undo} disabled={!snap.canUndo} aria-label="Undo (Z)" title="Undo (Z)">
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
              <button key={t} className={`quick-key t-${t} ${flash === t ? "flash" : ""} ${current === t ? "current" : ""}`} onClick={() => (setFlash(t), haptic("select"), onTier(key!, t))} aria-keyshortcuts={t}>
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
