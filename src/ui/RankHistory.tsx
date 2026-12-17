"use client";
// Rank history: how decisions moved the ranking, reconstructed off-thread from the evidence log.
import { useEffect, useId, useMemo, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Action, EntityKey } from "@/domain/types";
import type { HistoryInput, HistoryPoint } from "@/engine/history";
import type { HistoryResult } from "@/client/history.worker";
import type { ShelfSnapshot } from "@/client/store";
import { Dialog } from "./primitives";
import { copyForUnit, useCopy, type UiCopy } from "./copy";
import { useChartSize } from "./useChartSize";

/** Plot height before layout has measured anything (and the floor it never shrinks below). */
const H_DEFAULT = 280;
const H_MIN = 140;
/** Below this plot width track three titles instead of five. */
const COMPACT = 520;
/** From this pane width the tracked titles sit in a panel beside the chart; below it, in a Details sheet. */
const WIDE = 680;
/** Theme tokens (globals.css): each palette has its own series colours; the pinned line is the accent. */
const PIN_COLOR = "var(--chart-pin)";
const COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"];
const DASHES = ["", "6 3", "2 3", "8 3 2 3", "", "6 3"];

// Every visible string that names the items being ranked lives here, worded for the pile's unit.
export function historyCopy(c: UiCopy) {
  return {
    many: (n: number) => `${n} ${c.plural}`,
    unknown: `Unknown ${c.singular}`,
    pin: `Pin ${c.aOne}`,
    pinSearch: `Search your ${c.plural}`,
    matches: `Matching ${c.plural}`,
    noMatch: `No ranked ${c.singular} matches.`,
    tracked: `Tracked ${c.plural} at this decision`,
    caption: `Rank of each tracked ${c.singular} after each displayed decision`,
  };
}
type HistoryCopy = ReturnType<typeof historyCopy>;
const BOOK_COPY = historyCopy(copyForUnit("book"));

/** One sentence for what a decision did. `name` resolves a key to a title. */
export function describeAction(a: Action, name: (k: EntityKey) => string, COPY: HistoryCopy = BOOK_COPY): string {
  const many = (keys: EntityKey[]) => (keys.length === 1 ? name(keys[0]) : COPY.many(keys.length));
  switch (a.t) {
    case "judge":
      if (a.r === "tie") return `${name(a.a)} tied ${name(a.b)}`;
      return a.r === "a" ? `${name(a.a)} beat ${name(a.b)}` : `${name(a.b)} beat ${name(a.a)}`;
    case "tier":
      return a.tier ? `Placed ${many(a.keys)} in tier ${a.tier}` : `Removed ${many(a.keys)} from the tiers`;
    case "place":
      return `Moved ${many(a.keys)} to position ${a.position}`;
    case "exclude":
      return `Excluded ${many(a.keys)}`;
    case "restore":
      return `Restored ${many(a.keys)}`;
    case "undo":
      return "Undid an earlier decision";
    default:
      return "Skipped a comparison";
  }
}

/** 1, then multiples of a round step up to `worst`. */
function rankTicks(worst: number): number[] {
  const raw = Math.max(1, (worst - 1) / 4);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out = [1];
  for (let r = step; r <= worst; r += step) if (r > 1) out.push(r);
  return out;
}

type Load = { points: HistoryPoint[] | null; error: boolean };

export function RankHistory({ snap, onInspect }: { snap: ShelfSnapshot; onInspect: (key: EntityKey) => void }) {
  const payload = snap.payload;
  const entities = payload?.entities;
  const seeds = payload?.seeds;
  const events = snap.events;
  const proj = snap.projection;
  const topN = proj?.topN ?? 10;
  const input = useMemo<HistoryInput | null>(
    () => (entities && seeds ? { members: entities.map((e) => e.key), seeds: Object.entries(seeds), events, topN } : null),
    [entities, seeds, events, topN],
  );

  const [load, setLoad] = useState<Load>({ points: null, error: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!input) return;
    let live = true;
    let worker: Worker | null = null;
    const fail = () => {
      if (live) setLoad((l) => ({ ...l, error: true }));
    };
    try {
      worker = new Worker(new URL("../client/history.worker.ts", import.meta.url), { type: "module" });
    } catch {
      fail();
      return;
    }
    worker.onmessage = (e: MessageEvent<HistoryResult>) => {
      if (!live) return;
      if (e.data && "points" in e.data) setLoad({ points: e.data.points, error: false });
      else setLoad((l) => ({ ...l, error: true }));
    };
    worker.onerror = fail;
    setLoad((l) => (l.error ? { ...l, error: false } : l));
    worker.postMessage(input);
    return () => {
      live = false;
      worker?.terminate();
    };
  }, [input, attempt]);

  // The final checkpoint is today's ranking, so it must match the Ranking view exactly.
  const points = useMemo(() => {
    const p = load.points;
    if (!p?.length || !proj) return p;
    return [...p.slice(0, -1), { ...p[p.length - 1], order: proj.order }];
  }, [load.points, proj]);

  if (load.error)
    return (
      <div className="ins-empty" role="alert">
        <span>Rank history couldn’t load.</span>
        <button
          className="btn"
          onClick={() => {
            setLoad({ points: null, error: false });
            setAttempt((a) => a + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!points) return <p className="muted" role="status">Loading rank history…</p>;
  if (points.length < 2)
    return (
      <div className="ins-empty">
        <span className="muted">Make another decision to see how ranks change.</span>
      </div>
    );
  return <HistoryChart snap={snap} points={points} onInspect={onInspect} />;
}

function HistoryChart({ snap, points, onInspect }: { snap: ShelfSnapshot; points: HistoryPoint[]; onInspect: (key: EntityKey) => void }) {
  const copy = useCopy(snap);
  const COPY = useMemo(() => historyCopy(copy), [copy]);
  const [boxRef, box] = useChartSize<HTMLDivElement>();
  const [plotRef, plot] = useChartSize<HTMLDivElement>();
  const wide = box.width >= WIDE;
  const compact = plot.width > 0 && plot.width < COMPACT;
  const W = plot.width || 320;
  const H = plot.height > 0 ? Math.max(H_MIN, plot.height) : H_DEFAULT;
  const last = points.length - 1;
  const total = points[last].decision;
  const sampled = points.length < total;
  const name = (k: EntityKey) => snap.entities.get(k)?.name ?? COPY.unknown;

  const [cursor, setCursor] = useState<number | null>(null);
  const idx = cursor == null ? last : Math.min(cursor, last);
  const [pinned, setPinned] = useState<EntityKey | null>(null);
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState(false);
  const [table, setTable] = useState(false);
  const pinId = useId();

  const ranks = useMemo(() => points.map((p) => new Map(p.order.map((k, i) => [k, i + 1]))), [points]);
  const everRanked = useMemo(() => {
    const seen = new Set<EntityKey>();
    for (const p of points) for (const k of p.order) seen.add(k);
    return [...seen];
  }, [points]);

  const K = compact ? 3 : 5;
  const tracked = useMemo(() => {
    const top = points[last].order.slice(0, K);
    return pinned && !top.includes(pinned) ? [...top, pinned] : top;
  }, [points, last, K, pinned]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return everRanked
      .filter((k) => {
        const e = snap.entities.get(k);
        return e ? `${e.name} ${e.authors.join(" ")}`.toLowerCase().includes(q) : false;
      })
      .slice(0, 6);
  }, [query, everRanked, snap.entities]);

  const m = { l: 34, r: 14, t: 28, b: 46 };
  const iw = Math.max(10, W - m.l - m.r);
  const ih = Math.max(10, H - m.t - m.b);
  let worst = 2;
  for (const k of tracked) for (const r of ranks) worst = Math.max(worst, r.get(k) ?? 0);
  const d0 = points[0].decision;
  const span = Math.max(1, points[last].decision - d0);
  const sx = (i: number) => m.l + ((points[i].decision - d0) / span) * iw;
  const sy = (rank: number) => m.t + ((rank - 1) / (worst - 1)) * ih;
  const yTicks = rankTicks(worst).filter((r, i, all) => ih >= 120 || i === 0 || i === all.length - 1 || i % 2 === 0);
  const xCount = Math.min(points.length, compact ? 3 : 6);
  const xTickIdx = [...new Set(Array.from({ length: xCount }, (_, i) => Math.round((i * last) / Math.max(1, xCount - 1))))];

  const colorOf = (k: EntityKey, i: number) => (k === pinned ? PIN_COLOR : COLORS[i % COLORS.length]);

  const lines = tracked.map((k, ti) => {
    const runs: number[][] = [];
    let run: number[] = [];
    points.forEach((_, i) => {
      if (ranks[i].has(k)) run.push(i);
      else if (run.length) {
        runs.push(run);
        run = [];
      }
    });
    if (run.length) runs.push(run);
    return { k, ti, runs, color: colorOf(k, ti), pin: k === pinned };
  });
  // Pinned line last so it draws on top.
  lines.sort((a, b) => Number(a.pin) - Number(b.pin));

  const nearest = (e: ReactPointerEvent<SVGSVGElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(sx(i) - x) < Math.abs(sx(best) - x)) best = i;
    setCursor(best);
  };

  const pt = points[idx];
  const prev = idx > 0 ? ranks[idx - 1] : null;
  const date = new Date(pt.at);
  const dateText = Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const pinName = pinned ? name(pinned) : "";
  // From the Details sheet, close it so the inspector is not hidden behind it.
  const inspect = (k: EntityKey) => {
    setDetails(false);
    onInspect(k);
  };

  const meta = (
    <p className="rh-meta muted num">
      {sampled ? `${points.length} of ${total} decisions` : `${total} ${total === 1 ? "decision" : "decisions"}`}
      {sampled ? ". Movement spans sampled intervals, not necessarily one vote." : ""}
    </p>
  );

  const pinTools: ReactNode = (
    <>
      <div className="rh-pin">
        <label htmlFor={pinId}>{COPY.pin}</label>
        <input id={pinId} type="search" className="input" value={query} placeholder={COPY.pinSearch} autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
      </div>
      {query.trim() ? (
        matches.length ? (
          <ul className="rh-matches" aria-label={COPY.matches}>
            {matches.map((k) => (
              <li key={k}>
                <button
                  className="btn small"
                  onClick={() => {
                    setPinned(k);
                    setQuery("");
                  }}
                >
                  <span className="serif">{name(k)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted rh-none">{COPY.noMatch}</p>
        )
      ) : null}
      {pinned ? (
        <p className="rh-pinned">
          <span>
            Pinned: <b className="serif">{pinName}</b>
          </span>
          <button className="btn small" onClick={() => setPinned(null)} aria-label={`Unpin ${pinName}`}>
            Unpin
          </button>
        </p>
      ) : null}
    </>
  );

  const list = (
    <ul className="rh-list" aria-label={COPY.tracked}>
      {tracked.map((k, ti) => {
        const r = ranks[idx].get(k);
        const before = prev?.get(k);
        let move: ReactNode = null;
        if (prev) {
          if (r == null) move = null;
          else if (before == null) move = <span className="rh-new">New</span>;
          else if (before === r) move = <span className="muted">no change</span>;
          else {
            const up = before - r;
            move = (
              <span className={up > 0 ? "rh-up" : "rh-down"}>
                <span aria-hidden="true">{up > 0 ? `+${up}` : `−${-up}`}</span>
                <span className="sr-only">{up > 0 ? `up ${up}` : `down ${-up}`}</span>
              </span>
            );
          }
        }
        const color = colorOf(k, ti);
        return (
          <li key={k} className={k === pinned ? "pin" : undefined}>
            <i className={k === pinned ? "rh-swatch sq" : "rh-swatch"} style={{ "--c": color } as CSSProperties} aria-hidden="true" />
            <button className="rh-title serif" onClick={() => inspect(k)}>
              {name(k)}
            </button>
            <span className="rh-rank num">{r == null ? <span className="muted">Not ranked</span> : `#${r}`}</span>
            <span className="rh-move num">{move}</span>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className={`rh ${wide ? "wide" : "narrow"}`} ref={boxRef}>
      <div className="rh-main">
        <div className="rh-top">
          {wide ? (
            meta
          ) : (
            <p className="rh-now num">
              <b>Decision {pt.decision}</b> of {total}
              <span aria-hidden="true"> · </span>
              <span className="rh-what">{describeAction(pt.action, name, COPY)}</span>
            </p>
          )}
          <span className="rh-spacer" />
          {wide ? null : (
            <button className="btn small" onClick={() => setDetails(true)} aria-haspopup="dialog">
              Details
            </button>
          )}
          <button className="btn small" onClick={() => setTable(true)} aria-haspopup="dialog">
            Table
          </button>
        </div>

        <div ref={plotRef} className="rh-chart" data-testid="rh-plot">
          <svg
            width={W}
            height={H}
            role="img"
            aria-label="Rank history chart: rank on the vertical axis with 1 at the top, decision number across. A table lists the same ranks."
            onPointerMove={nearest}
            onPointerDown={nearest}
          >
            {yTicks.map((r) => (
              <g key={`y${r}`}>
                <line x1={m.l} x2={W - m.r} y1={sy(r)} y2={sy(r)} className="rh-grid" />
                <text x={m.l - 8} y={sy(r)} dy="0.32em" textAnchor="end" className="rh-tick">
                  {r}
                </text>
              </g>
            ))}
            {xTickIdx.map((i) => (
              <text key={`x${i}`} x={sx(i)} y={H - 26} textAnchor={i === 0 ? "start" : i === last ? "end" : "middle"} className="rh-tick">
                {points[i].decision}
              </text>
            ))}
            <text x={0} y={12} textAnchor="start" className="rh-axis">
              Rank
            </text>
            <text x={(m.l + W - m.r) / 2} y={H - 6} textAnchor="middle" className="rh-axis">
              Decision
            </text>
            {lines.map((l) => (
              <g key={l.k} className={l.pin ? "rh-line pin" : "rh-line"} style={{ "--c": l.color } as CSSProperties} strokeDasharray={l.pin ? undefined : DASHES[l.ti % DASHES.length] || undefined}>
                {l.runs.map((run, ri) =>
                  run.length > 1 ? (
                    <polyline key={ri} fill="none" strokeWidth={l.pin ? 3.5 : 1.75} strokeLinejoin="round" points={run.map((i) => `${sx(i)},${sy(ranks[i].get(l.k)!)}`).join(" ")} />
                  ) : (
                    <circle key={ri} cx={sx(run[0])} cy={sy(ranks[run[0]].get(l.k)!)} r={l.pin ? 4.5 : 3.2} stroke="none" />
                  ),
                )}
                {l.pin
                  ? l.runs.flat().map((i) => <rect key={`m${i}`} x={sx(i) - 3.5} y={sy(ranks[i].get(l.k)!) - 3.5} width={7} height={7} className="rh-mark" strokeWidth={1} />)
                  : null}
              </g>
            ))}
            <line x1={sx(idx)} x2={sx(idx)} y1={m.t} y2={H - m.b} className="rh-cursor" data-testid="rh-cursor" />
            {tracked.map((k, ti) => {
              const r = ranks[idx].get(k);
              return r == null ? null : <circle key={`c${k}`} cx={sx(idx)} cy={sy(r)} r={4.5} className="rh-dot" style={{ "--c": colorOf(k, ti) } as CSSProperties} strokeWidth={1.5} />;
            })}
          </svg>
        </div>

        <div className="rh-scrub">
          <label htmlFor={`${pinId}-r`}>Scrub through decisions</label>
          <input
            id={`${pinId}-r`}
            type="range"
            min={0}
            max={last}
            step={1}
            value={idx}
            onChange={(e) => setCursor(Number(e.target.value))}
            aria-valuetext={`Decision ${pt.decision} of ${total}`}
          />
        </div>
      </div>

      {wide ? (
        <aside className="rh-side" aria-label="Decision details">
          <div className="rh-detail">
            <p className="rh-when num">
              <b>Decision {pt.decision}</b> of {total}
              {dateText ? <span className="muted"> · {dateText}</span> : null}
            </p>
            <p className="rh-what">{describeAction(pt.action, name, COPY)}</p>
            <p className="muted num">{pt.order.length.toLocaleString()} ranked</p>
          </div>
          {list}
          {pinTools}
        </aside>
      ) : null}

      <Dialog open={!wide && details} onClose={() => setDetails(false)} label="Rank history details">
        <h2>Rank history</h2>
        <div className="rh-sheet">
          <p className="muted num rh-sheet-when">
            {pt.order.length.toLocaleString()} ranked
            {dateText ? ` · ${dateText}` : ""}
          </p>
          {meta}
          {list}
          {pinTools}
        </div>
        <div className="dialog-actions">
          <button className="btn" onClick={() => setDetails(false)}>
            Close
          </button>
        </div>
      </Dialog>

      <Dialog open={table} onClose={() => setTable(false)} label="Table of displayed ranks" wide>
        <h2>Table of displayed ranks</h2>
        <div className="rh-scroll" role="region" aria-label="Rank history table" tabIndex={0}>
          <table className="rh-table num">
            <caption className="sr-only">{COPY.caption}</caption>
            <thead>
              <tr>
                <th scope="col">Decision</th>
                {tracked.map((k) => (
                  <th key={k} scope="col" className="serif">
                    {name(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((p, i) => (
                <tr key={p.seq} className={i === idx ? "on" : undefined}>
                  <th scope="row">{p.decision}</th>
                  {tracked.map((k) => {
                    const r = ranks[i].get(k);
                    return (
                      <td key={k}>
                        {r ?? (
                          <>
                            <span aria-hidden="true">–</span>
                            <span className="sr-only">Not ranked</span>
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="dialog-actions">
          <button className="btn" onClick={() => setTable(false)}>
            Close
          </button>
        </div>
      </Dialog>
    </div>
  );
}
