"use client";
import { DndContext, DragOverlay, type Announcements, KeyboardSensor, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent, type KeyboardCoordinateGetter } from "@dnd-kit/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { GripVertical, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Entity, EntityKey, Projection, Tier } from "@/domain/types";
import { TIERS } from "@/domain/types";
import { directCounts } from "@/engine/insights";
import type { ShelfSnapshot } from "@/client/store";
import { EntityCover } from "./Cover";
import { isGroup, useCopy } from "./copy";
import { haptic } from "@/client/native";
import { DRAG_INSTRUCTIONS, setDragActive } from "./dragState";
import { Dialog, Menu, useItemMenu, type ItemMenuHandlers } from "./primitives";

const ROW = 64;
/** A finger that lifts within this distance of where it landed held still: it dropped nothing. */
const STILL_PX = 8;

/** Arrow keys move a picked-up row one row at a time (the default is 25px, a third of a row). */
const rowKeys: KeyboardCoordinateGetter = (event, { currentCoordinates }) => {
  if (event.code !== "ArrowDown" && event.code !== "ArrowUp") return undefined;
  event.preventDefault();
  return { x: currentCoordinates.x, y: currentCoordinates.y + (event.code === "ArrowDown" ? ROW : -ROW) };
};

export type RankingProps = {
  snap: ShelfSnapshot;
  selected: EntityKey[];
  setSelected: (k: EntityKey[]) => void;
  onInspect: (k: EntityKey) => void;
  onPlace: (keys: EntityKey[], position: number) => void;
  onTier: (keys: EntityKey[], tier: Tier | null) => void;
  onExclude: (keys: EntityKey[]) => void;
  onRankUnplaced: () => void;
};

export function Ranking(p: RankingProps) {
  const { snap } = p;
  const copy = useCopy(snap);
  const projection = snap.projection as Projection;
  const [query, setQuery] = useState("");
  // The keys the "Move to…" dialog is for: the selection from its bar, or one row from its menu.
  const [moveKeys, setMoveKeys] = useState<EntityKey[] | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastClicked = useRef<number | null>(null);
  const active = useMemo(() => new Set(snap.active), [snap.active]);
  const counts = useMemo(() => directCounts(snap.state.judgments, active), [snap.state.judgments, active]);
  const order = projection.order.filter((k) => snap.entities.has(k) && active.has(k));
  const unplaced = projection.unplaced.filter((k) => snap.entities.has(k) && active.has(k));
  const q = query.trim().toLowerCase();
  const rows = q ? order.filter((k) => matchQuery(snap.entities.get(k)!, q)) : order;
  const N = order.length;

  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const m = listRef.current?.offsetTop ?? 0;
    if (m !== margin) setMargin(m);
  });
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 10,
    scrollMargin: margin,
  });

  // --------------------------------------------------------------- drag & drop
  // Mouse and touch apart: a pointer sensor would claim the finger first, and a swipe would become a drag.
  // The grip is only for dragging, so it needs no hold.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: STILL_PX }, bypassActivationConstraint: ({ event }) => !!(event.target as Element).closest(".row-handle") }),
    useSensor(KeyboardSensor, { coordinateGetter: rowKeys }),
  );
  useEffect(() => () => setDragActive(false), []);
  const nameOf = (k: EntityKey) => snap.entities.get(k)?.name ?? "item";
  const [dragging, setDragging] = useState<EntityKey | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const dragIds = (k: EntityKey) => (p.selected.includes(k) ? [...order, ...unplaced].filter((x) => p.selected.includes(x)) : [k]);
  // A keyboard drag moves the row by whole rows, so its slot follows the row's index and the steps taken;
  // the overlay's geometry (taller than a row, and off-centre by its own padding) would round to the wrong slot.
  const keyboardDrag = useRef(false);
  const slotFor = (e: DragMoveEvent | DragEndEvent): number | null => {
    const from = order.indexOf(String(e.active.id));
    if (keyboardDrag.current && from >= 0) {
      const to = Math.max(0, Math.min(N - 1, from + Math.round(e.delta.y / ROW)));
      return to > from ? to + 1 : to;
    }
    const list = listRef.current;
    const rect = e.active.rect.current.translated;
    if (!list || !rect) return null;
    const top = list.getBoundingClientRect().top;
    const y = rect.top + rect.height / 2 - top;
    return Math.max(0, Math.min(N, Math.round(y / ROW)));
  };
  /** The position (1-based, among the others) a drop in `slot` gives the dragged row. */
  const positionFor = (key: EntityKey, s: number) => {
    const before = dragIds(key).filter((k) => {
      const i = order.indexOf(k);
      return i >= 0 && i < s;
    }).length;
    return s - before + 1;
  };
  const onStart = (e: DragStartEvent) => {
    haptic("impact");
    setDragActive(true);
    keyboardDrag.current = typeof KeyboardEvent !== "undefined" && e.activatorEvent instanceof KeyboardEvent;
    setDragging(String(e.active.id));
  };
  // The slot the last move or drop settled on, for the announcements (their events carry no geometry).
  const lastSlot = useRef<number | null>(null);
  const onMove = (e: DragMoveEvent) => {
    lastSlot.current = e.over ? slotFor(e) : null;
    setSlot(lastSlot.current);
  };
  const finish = () => {
    setDragActive(false);
    setDragging(null);
    setSlot(null);
  };
  const onEnd = (e: DragEndEvent) => {
    const s = (lastSlot.current = e.over ? slotFor(e) : null);
    const key = String(e.active.id);
    finish();
    if (s == null || (!keyboardDrag.current && Math.hypot(e.delta.x, e.delta.y) <= STILL_PX)) return;
    haptic("select");
    p.onPlace(dragIds(key), positionFor(key, s));
  };
  const where = (k: EntityKey) => (lastSlot.current == null ? undefined : `position ${positionFor(k, lastSlot.current)} of ${N}`);
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const k = String(active.id);
      lastSlot.current = null;
      return `Picked up ${nameOf(k)}, at position ${order.indexOf(k) + 1} of ${N}.`;
    },
    onDragMove: ({ active }) => {
      const at = where(String(active.id));
      return at && `${nameOf(String(active.id))}: ${at}.`;
    },
    onDragOver: () => undefined,
    onDragEnd: ({ active }) => {
      const k = String(active.id);
      const at = where(k);
      return at ? `Dropped ${nameOf(k)} at ${at}.` : `Dropped ${nameOf(k)} outside the list. It stays at position ${order.indexOf(k) + 1} of ${N}.`;
    },
    onDragCancel: ({ active }) => `Cancelled. ${nameOf(String(active.id))} stays at position ${order.indexOf(String(active.id)) + 1} of ${N}.`,
  };

  // The menu of a row or an unranked cover: the way to move it without dragging. It acts on the selection when the item is part of it.
  const itemMenu = useItemMenu<EntityKey>((k) => {
    const ids = p.selected.includes(k) ? p.selected : [k];
    return [
      { label: "Details", onSelect: () => p.onInspect(k) },
      "sep",
      { label: "Move to…", onSelect: () => setMoveKeys(ids) },
      { label: "Move to top", onSelect: () => p.onPlace(ids, 1) },
      { label: "Move to bottom", onSelect: () => p.onPlace(ids, N + 1) },
      "sep",
      { label: "Exclude from pile", danger: true, onSelect: () => p.onExclude(ids) },
    ];
  }, { longPress: true });

  const toggle = (k: EntityKey, index: number, shift: boolean) => {
    if (shift && lastClicked.current != null) {
      const [a, b] = [lastClicked.current, index].sort((x, y) => x - y);
      const range = rows.slice(a, b + 1);
      p.setSelected([...new Set([...p.selected, ...range])]);
    } else p.setSelected(p.selected.includes(k) ? p.selected.filter((x) => x !== k) : [...p.selected, k]);
    lastClicked.current = index;
  };

  return (
    <DndContext sensors={sensors} accessibility={{ announcements, screenReaderInstructions: DRAG_INSTRUCTIONS }} onDragStart={onStart} onDragMove={onMove} onDragEnd={onEnd} onDragCancel={finish}>
      <div className="view-scroll" ref={scrollRef}>
        {unplaced.length > 0 && !q && (
          <section className="unranked" aria-label="Not ranked yet">
            <div className="unranked-head">
              <b>Not ranked</b>
              <span className="faint num">{unplaced.length}</span>
              <span className="spacer" />
              <button className="btn small" onClick={p.onRankUnplaced}>
                Compare unranked
              </button>
            </div>
            <div className="unranked-row">
              {unplaced.slice(0, 60).map((k) => (
                <TrayItem key={k} entity={snap.entities.get(k)!} selected={p.selected.includes(k)} onClick={(shift) => (shift ? toggle(k, -1, false) : p.onInspect(k))} menu={itemMenu.bind(k, "release")} />
              ))}
              {unplaced.length > 60 && <span className="faint num">+{unplaced.length - 60} more</span>}
            </div>
          </section>
        )}

        <div className="list-head">
          <label className="search small">
            <Search size={15} />
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this pile" aria-label="Search this pile" data-shelf-search />
            {query && (
              <button className="btn quiet small icon" onClick={() => setQuery("")} aria-label="Clear search">
                <X size={14} />
              </button>
            )}
          </label>
          <span className="faint list-legend">
            <span className="legend-bar" /> estimated 90% range
          </span>
          {snap.projection?.manualOrder && <span className="placed-note faint">Placed by you · future comparisons can adjust this</span>}
        </div>

        {N === 0 ? (
          <div className="empty-list">
            <p className="empty-title">Nothing ranked yet.</p>
            <p className="faint">Compare {copy.plural} to build the ranking.</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="empty-list">
            <p className="empty-title">No matching {copy.plural}</p>
            <button className="btn small" onClick={() => setQuery("")}>
              Clear search
            </button>
          </div>
        ) : (
          <ListDrop listRef={listRef} height={virt.getTotalSize()} disabled={!!q}>
            {slot != null && dragging && <div className="drop-line" style={{ top: slot * ROW - 1 }} />}
            {virt.getVirtualItems().map((v) => {
              const k = rows[v.index];
              const e = snap.entities.get(k)!;
              const est = projection.estimates[k];
              const c = counts.get(k);
              return (
                <Row
                  key={k}
                  entity={e}
                  rank={order.indexOf(k) + 1}
                  N={N}
                  lo={est?.lo ?? 0}
                  hi={est?.hi ?? 0}
                  comparisons={c ? c.wins + c.losses + c.ties : 0}
                  record={c ? `${c.wins}–${c.losses}${c.ties ? `–${c.ties}` : ""}` : "no direct comparisons"}
                  tier={snap.state.tiers.get(k) ?? null}
                  placed={!!projection.manualOrder && snap.state.targets.has(k)}
                  selected={p.selected.includes(k)}
                  dragDisabled={!!q}
                  dimmed={!!dragging && dragIds(dragging).includes(k)}
                  style={{ top: v.start - virt.options.scrollMargin }}
                  onToggle={(shift) => toggle(k, v.index, shift)}
                  onInspect={() => p.onInspect(k)}
                  menu={itemMenu.bind(k)}
                />
              );
            })}
          </ListDrop>
        )}
      </div>

      {itemMenu.element}
      <DragOverlay dropAnimation={null}>
        {dragging && snap.entities.get(dragging) ? (
          <div className="drag-ghost">
            <EntityCover entity={snap.entities.get(dragging)!} width={34} />
            <b>{snap.entities.get(dragging)!.name}</b>
            {dragIds(dragging).length > 1 && <span className="faint">+{dragIds(dragging).length - 1}</span>}
          </div>
        ) : null}
      </DragOverlay>

      {p.selected.length > 0 && (
        <div className="selection-bar" role="toolbar" aria-label={`Selected ${copy.plural}`}>
          <b className="num">{p.selected.length} selected</b>
          <button className="btn small" onClick={() => p.onPlace(p.selected, 1)}>
            Top
          </button>
          <button className="btn small" onClick={() => p.onPlace(p.selected, N + 1)}>
            Bottom
          </button>
          <button className="btn small" onClick={() => setMoveKeys(p.selected)}>
            Move to…
          </button>
          <Menu
            trigger={(t) => (
              <button className="btn small" {...t}>
                Tier
              </button>
            )}
            items={[...TIERS.map((t) => ({ label: `${t} tier`, hint: t, onSelect: () => p.onTier(p.selected, t) })), "sep" as const, { label: "Unplace from tiers", onSelect: () => p.onTier(p.selected, null) }]}
          />
          <button className="btn small danger" onClick={() => p.onExclude(p.selected)}>
            Exclude
          </button>
          <button className="btn small quiet icon" onClick={() => p.setSelected([])} aria-label="Clear selection">
            <X size={15} />
          </button>
        </div>
      )}
      <MoveDialog key={moveKeys?.join("|") ?? ""} open={moveKeys != null} onClose={() => setMoveKeys(null)} max={N + 1} count={moveKeys?.length ?? 0} noun={copy.noun} onMove={(pos) => (p.onPlace(moveKeys ?? [], pos), setMoveKeys(null))} />
    </DndContext>
  );
}

function matchQuery(e: Entity, q: string) {
  return e.name.toLowerCase().includes(q) || e.authors.some((a) => a.toLowerCase().includes(q));
}

function ListDrop({ listRef, height, disabled, children }: { listRef: React.RefObject<HTMLDivElement | null>; height: number; disabled: boolean; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id: "ranking", disabled });
  return (
    <div
      ref={(n) => {
        setNodeRef(n);
        listRef.current = n;
      }}
      className="rank-list"
      role="list"
      style={{ height }}
    >
      {children}
    </div>
  );
}

type RowProps = {
  entity: Entity;
  rank: number;
  N: number;
  lo: number;
  hi: number;
  comparisons: number;
  record: string;
  tier: Tier | null;
  placed: boolean;
  selected: boolean;
  dragDisabled: boolean;
  dimmed: boolean;
  style: CSSProperties;
  onToggle: (shift: boolean) => void;
  onInspect: () => void;
  menu: ItemMenuHandlers;
};

function Row(r: RowProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef } = useDraggable({ id: r.entity.key, disabled: r.dragDisabled });
  const pos = (x: number) => (r.N > 1 ? ((x - 1) / (r.N - 1)) * 100 : 50);
  return (
    <div ref={setNodeRef} role="listitem" className={`rank-row ${r.selected ? "sel" : ""} ${r.dimmed ? "dim" : ""}`} style={r.style}>
      <label className="row-check">
        <input type="checkbox" checked={r.selected} onChange={() => undefined} onClick={(e) => r.onToggle(e.shiftKey)} aria-label={`Select ${r.entity.name}`} />
      </label>
      <button ref={setActivatorNodeRef} className="row-handle" {...listeners} {...attributes} aria-label={`Drag ${r.entity.name}`} disabled={r.dragDisabled}>
        <GripVertical size={16} />
      </button>
      <span className="row-rank num">{r.rank}</span>
      <button className="row-book" onClick={(e) => (e.shiftKey ? r.onToggle(true) : r.onInspect())} {...r.menu}>
        <EntityCover entity={r.entity} width={36} />
        <span className="row-text">
          <b>{r.entity.name}</b>
          <i>
            {r.entity.authors.slice(0, 2).join(", ")}
            {isGroup(r.entity) ? ` · ${r.entity.bookIds.length} books` : ""}
          </i>
        </span>
      </button>
      <span className="row-range" title={`Estimated 90% range: #${r.lo}–#${r.hi}`} aria-label={`Estimated 90% range ${r.lo} to ${r.hi}`}>
        <span className="axis" />
        <span className="band" style={{ left: `${pos(r.lo)}%`, width: `${Math.max(1.5, pos(r.hi) - pos(r.lo))}%` }} />
        <span className="dot" style={{ left: `${pos(r.rank)}%` }} />
      </span>
      <span className="row-ev num" title={r.record}>
        {r.placed ? <span className="placed-tag">placed</span> : null}
        {r.comparisons}
        <span className="faint"> cmp</span>
      </span>
      <span className={`tier-chip ${r.tier ? `t-${r.tier}` : "none"}`} title={r.tier ? `Your tier: ${r.tier}` : "No tier"}>
        {r.tier ?? "·"}
      </span>
    </div>
  );
}

function TrayItem({ entity, selected, onClick, menu }: { entity: Entity; selected: boolean; onClick: (shift: boolean) => void; menu: ItemMenuHandlers }) {
  const { attributes, listeners, setNodeRef } = useDraggable({ id: entity.key });
  return (
    <button
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      {...menu}
      onKeyDown={(e) => {
        menu.onKeyDown(e);
        if (!e.defaultPrevented) listeners?.onKeyDown?.(e);
      }}
      className={`unranked-item ${selected ? "sel" : ""}`}
      onClick={(e) => onClick(e.shiftKey)}
      title={entity.name}
      aria-label={`${entity.name}, not ranked yet`}
    >
      <EntityCover entity={entity} width={52} />
    </button>
  );
}

function MoveDialog({ open, onClose, max, count, noun, onMove }: { open: boolean; onClose: () => void; max: number; count: number; noun: (n: number) => string; onMove: (pos: number) => void }) {
  const [v, setV] = useState("1");
  return (
    <Dialog open={open} onClose={onClose} label="Move to position">
      <h2>Move to position</h2>
      <p className="muted">
        {count === 1 ? `The ${noun(1)}` : `The ${count} ${noun(count)}`} will start at this position. Future comparisons can still adjust it.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const n = Math.max(1, Math.min(max, Math.round(Number(v) || 1)));
          onMove(n);
        }}
      >
        <label className="field">
          <span>Position (1–{max})</span>
          <input className="input" type="number" min={1} value={v} onChange={(e) => setV(e.target.value)} autoFocus inputMode="numeric" />
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Move
          </button>
        </div>
      </form>
    </Dialog>
  );
}
