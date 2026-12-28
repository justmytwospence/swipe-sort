"use client";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Info } from "lucide-react";
import type { Entity, EntityKey, Tier } from "@/domain/types";
import { directCounts, findLoops, majorityEdges, type Loop } from "@/engine/insights";
import type { ShelfSnapshot } from "@/client/store";
import { EntityCover } from "./Cover";
import { RankHistory } from "./RankHistory";
import { ChartContext, ChartFrame } from "./ChartFrame";
import { useHeightCompact, useSizeClass } from "./adaptive";
import { Dialog } from "./primitives";
import { useNativeControls } from "./useNativeControls";
import { useTheme } from "./Theme";
import { useChartSize } from "./useChartSize";
import { copyForUnit, useCopy, type UiCopy } from "./copy";
import "./insights.css";

// ------------------------------------------------------------------ charts

export type ChartId = "history" | "uncertainty" | "top" | "loops" | "ranges";
export const CHART_IDS: ChartId[] = ["history", "uncertainty", "top", "loops", "ranges"];

/** The chart named in the URL; a missing or unknown value is the history chart. */
export function parseChart(raw: string | null): ChartId {
  return CHART_IDS.includes(raw as ChartId) ? (raw as ChartId) : "history";
}

export type InsightsProps = {
  snap: ShelfSnapshot;
  /** The chart on screen; defaults to history. */
  chart?: ChartId;
  /** Switch charts (the workspace puts it in the URL); without it the component switches by itself. */
  onChartChange?: (chart: ChartId) => void;
  onInspect: (k: EntityKey) => void;
  onCompare: (k: EntityKey) => void;
  onStart: (goal: "continue" | "top" | "quick") => void;
};

// ------------------------------------------------------------------ copy
// Every visible string that names the items being ranked lives here.

export function insightsCopy(c: UiCopy) {
  return {
    label: { history: "History", uncertainty: "Uncertainty", top: "Top N", loops: "Loops", ranges: "Ranges" } satisfies Record<ChartId, string>,
    title: (ch: ChartId, topN: number | null) =>
      ({ history: "Rank history", uncertainty: "Rank uncertainty", top: topN ? `Top ${topN} chances` : "Top chances", loops: "Comparison loops", ranges: "Rank ranges" })[ch],
    blurb: (ch: ChartId, topN: number | null) =>
      ({
        history: `Reconstructed from your decisions using today’s ${c.plural} and starting scores.`,
        uncertainty: `Each dot is ${c.aOne}: comparisons made across, and the width of its 90% rank range up, the span of ranks it could truly hold.`,
        top: topN
          ? `Bars show each ${c.singular}'s chance of finishing in your top ${topN}; the shaded band marks 10% to 90%, where it is still open.`
          : `Bars show each ${c.singular}'s chance of finishing in your top list.`,
        loops: "Each ring is a cycle in your comparisons (A beats B beats C beats A), a place worth a second look rather than a mistake.",
        ranges: `Each bar is the 90% range of ranks ${c.aOne} might truly hold and the dot is its best single guess; long bars are open questions.`,
      })[ch],
    counts: [
      [`${c.singular} ranked`, `${c.plural} ranked`],
      ["comparison", "comparisons"],
      ["tier placement", "tier placements"],
      ["direct placement", "direct placements"],
    ] as const,
    loading: "Reading your pile…",
    empty: `Compare ${c.plural} to see rank estimates.`,
    noRanked: `No ranked ${c.plural} yet.`,
    noLoops: "No loops yet. They appear when your comparisons chase each other in a circle.",
    scatterLabel: (n: number) => `Scatter of ${n} ${c.plural}: comparisons made against width of rank range. A table version is available.`,
    captions: {
      top: (n: number) => `Each ${c.singular}’s chance of finishing in your top ${n}`,
      ranges: `The 90% range of ranks each ${c.singular} might hold`,
      loops: "The comparisons that make up each loop",
    },
    compareThis: `Compare this ${c.singular}`,
    find: `Find ${c.aOne}`,
    tableSearch: `Search ${c.plural}`,
    tablePlaceholder: c.isBook ? "Search title or author" : "Search title",
    noMatch: `No ${c.plural} match.`,
    certain: (n: number) => (n === 1 ? `${c.singular} is` : `${c.plural} are`),
    loopKind: (n: number) => (n === 3 ? "way tie" : `${c.singular} loop`),
  };
}
type InsightsCopy = ReturnType<typeof insightsCopy>;
/** The pile's copy for every chart below the root; books when rendered on their own. */
const CopyContext = createContext<InsightsCopy>(insightsCopy(copyForUnit("book")));

// ------------------------------------------------------------------ helpers

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Below this pane width the switcher is a select. */
const NARROW = 680;
/** Height of one Race or Ribbon row: pages hold as many as the measured plot fits. */
const ROW = 44;

/** Deterministic jitter in [-1, 1) so stacked integer points fan out the same way every render. */
function jitter(s: string, salt: number) {
  let x = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
  return ((x >>> 0) % 2000) / 1000 - 1;
}

function niceTicks(max: number, target: number): number[] {
  const raw = Math.max(1, max / target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) out.push(Math.round(v));
  return out;
}

const authorOf = (e: Entity) => e.authors[0] ?? "";

/** Rows per page for a measured plot height, at least one; unmeasured plots show ten. */
const rowsFit = (height: number, reserved: number) => (height > 0 ? Math.max(1, Math.floor((height - reserved) / ROW)) : 10);

function usePage(count: number, per: number) {
  // Remember the first row shown, so resizing keeps it on screen.
  const [first, setFirst] = useState(0);
  const pages = Math.max(1, Math.ceil(count / per));
  const page = Math.min(Math.floor(first / per), pages - 1);
  const start = page * per;
  return { page, pages, start, end: Math.min(count, start + per), go: (p: number) => setFirst(clamp(p, 0, pages - 1) * per) };
}

function Pager(p: { label: string; start: number; end: number; total: number; page: number; pages: number; go: (p: number) => void }) {
  if (p.pages <= 1) return null;
  return (
    <nav className="ins-pager" aria-label={p.label}>
      <button className="btn small" disabled={p.page === 0} onClick={() => p.go(p.page - 1)}>
        Previous
      </button>
      <span className="faint num" aria-live="polite">
        {p.start + 1}–{p.end} of {p.total.toLocaleString()}
      </span>
      <button className="btn small" disabled={p.page >= p.pages - 1} onClick={() => p.go(p.page + 1)}>
        Next
      </button>
    </nav>
  );
}

/** A chart's numbers as a table; the first cell of each row is its header. */
function DataTable(p: { caption: string; head: string[]; children: ReactNode }) {
  return (
    <div className="ins-table">
      <div className="ins-table-scroll" role="region" aria-label={p.caption} tabIndex={0}>
        <table className="ins-data num">
          <caption className="sr-only">{p.caption}</caption>
          <thead>
            <tr>
              {p.head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{p.children}</tbody>
        </table>
      </div>
    </div>
  );
}

function Empty(p: { text: string; label?: string; onClick?: () => void }) {
  return (
    <div className="ins-empty">
      <span className="muted">{p.text}</span>
      {p.label && p.onClick ? (
        <button className="btn primary" onClick={p.onClick}>
          {p.label}
        </button>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ root

export function Insights(p: InsightsProps) {
  const copy = useCopy(p.snap);
  const COPY = useMemo(() => insightsCopy(copy), [copy]);
  const { snap } = p;
  const proj = snap.projection;
  const activeSet = useMemo(() => new Set<string>(snap.active), [snap.active]);
  const direct = useMemo(() => directCounts(snap.state.judgments, activeSet), [snap.state.judgments, activeSet]);
  const placed = useMemo(() => (proj ? proj.order.filter((k) => snap.entities.has(k) && proj.estimates[k]) : []), [proj, snap.entities]);
  const loading = !snap.payload;

  const [own, setOwn] = useState<ChartId>("history");
  const chart = p.chart ?? own;
  const setChart = (c: ChartId) => (p.onChartChange ? p.onChartChange(c) : setOwn(c));
  const [about, setAbout] = useState(false);

  const [rootRef, root] = useChartSize<HTMLDivElement>();
  const narrow = root.width > 0 && root.width < NARROW;
  const low = useHeightCompact();
  const size = useSizeClass();
  const [chartModal, setChartModal] = useState(false);
  const leaveFocus = useRef<(() => void) | null>(null);
  const frame = useMemo(() => ({ setModal: setChartModal, leaveFocus }), []);
  const { onInspect } = p;
  const inspect = useCallback(
    (k: EntityKey) => {
      // On large the inspector is a column of the page, which focus mode would cover.
      if (size === "large") leaveFocus.current?.();
      onInspect(k);
    },
    [size, onInspect],
  );
  const titleId = useId();

  const judged = snap.state.judgments.length;
  const more = () => p.onStart("continue");
  const noEvidence = !loading && placed.length === 0 && judged === 0;
  const topN = proj?.topN ?? null;
  const title = COPY.title(chart, topN);
  const counts = [placed.length, judged, snap.state.tiers.size, snap.state.targets.size];

  const step = (d: number) => setChart(CHART_IDS[(CHART_IDS.indexOf(chart) + d + CHART_IDS.length) % CHART_IDS.length]);

  const modal = about || chartModal;
  const nativeControls = useNativeControls({ surface: "insights", chart, modal }, (command, value) => {
    if (modal) return;
    if (command === "about") setAbout(true);
    else if (command === "previous") step(-1);
    else if (command === "next") step(1);
    else if (command === "chart" && value && CHART_IDS.includes(value as ChartId)) setChart(value as ChartId);
  });

  let body: ReactNode;
  if (loading) body = <p className="muted">{COPY.loading}</p>;
  else if (noEvidence) body = <Empty text={COPY.empty} label={nativeControls ? undefined : "Compare"} onClick={more} />;
  else if (chart === "history") body = <RankHistory snap={snap} onInspect={inspect} />;
  else if (chart === "uncertainty") body = placed.length ? <EvidenceMap snap={snap} placed={placed} direct={direct} onInspect={inspect} onCompare={p.onCompare} /> : <Empty text={COPY.noRanked} />;
  else if (chart === "top")
    body = proj && placed.length ? <Race snap={snap} placed={placed} topN={proj.topN} onInspect={inspect} onCompare={p.onCompare} onSettle={() => p.onStart("top")} /> : <Empty text={COPY.noRanked} />;
  else if (chart === "loops") body = <Loops snap={snap} activeSet={activeSet} onInspect={inspect} onCompare={p.onCompare} onMore={more} />;
  else body = placed.length ? <Ribbon snap={snap} placed={placed} onInspect={inspect} /> : <Empty text={COPY.noRanked} />;

  return (
    <CopyContext.Provider value={COPY}>
    <div className="insights-root" ref={rootRef} data-narrow={narrow || undefined} data-native-controls={nativeControls || undefined}>
      {!nativeControls && <header className="ins-bar">
        {narrow ? (
          <div className="ins-picker">
            <button className="btn small icon" onClick={() => step(-1)} aria-label="Previous chart" title="Previous chart">
              <ChevronLeft size={18} />
            </button>
            <select className="select" aria-label="Chart" value={chart} onChange={(e) => setChart(parseChart(e.target.value))}>
              {CHART_IDS.map((c) => (
                <option key={c} value={c}>
                  {COPY.label[c]}
                </option>
              ))}
            </select>
            <button className="btn small icon" onClick={() => step(1)} aria-label="Next chart" title="Next chart">
              <ChevronRight size={18} />
            </button>
          </div>
        ) : (
          <nav className="ins-tabs" aria-label="Charts">
            {CHART_IDS.map((c) => (
              <a
                key={c}
                href={`?view=insights&chart=${c}`}
                aria-current={c === chart ? "page" : undefined}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  setChart(c);
                }}
              >
                {COPY.label[c]}
              </a>
            ))}
          </nav>
        )}
        <button className={`btn small quiet ${narrow || low ? "icon" : ""}`} onClick={() => setAbout(true)} aria-label="About this chart" title="About this chart" aria-haspopup="dialog">
          <Info size={16} />
          {narrow || low ? null : <span>About this chart</span>}
        </button>
      </header>}

      <section className="ins-stage" aria-labelledby={titleId} data-chart={chart}>
        <h2 id={titleId} className="sr-only">
          {title}
        </h2>
        <ChartContext.Provider value={frame}>{body}</ChartContext.Provider>
      </section>

      <Dialog open={about} onClose={() => setAbout(false)} label="About this chart">
        <h2>{title}</h2>
        <p className="muted ins-about-text">{COPY.blurb(chart, topN)}</p>
        {!loading && (
          <ul className="ins-counts num" aria-label="Evidence so far">
            {COPY.counts.map(([one, many], i) => (
              <li key={one}>
                <b>{counts[i].toLocaleString()}</b> {counts[i] === 1 ? one : many}
              </li>
            ))}
          </ul>
        )}
        <p className="rh-how">
          <a href="/methodology">How rankings work</a>
        </p>
        <div className="dialog-actions">
          <button className="btn" onClick={() => setAbout(false)}>
            Close
          </button>
        </div>
      </Dialog>
    </div>
    </CopyContext.Provider>
  );
}

// ------------------------------------------------------------------ 1. evidence map

type Kind = "thin" | "close" | "settled" | "early";
type Pt = { k: EntityKey; title: string; author: string; rank: number; lo: number; hi: number; w: number; c: number; kind: Kind };

/** Theme tokens (globals.css); SVG and HTML resolve them, the canvas reads their values. */
const KIND_COLOR: Record<Kind, string> = { thin: "var(--chart-thin)", close: "var(--chart-close)", settled: "var(--chart-settled)", early: "var(--chart-early)" };
const KINDS: Kind[] = ["early", "settled", "close", "thin"];
const X_SPLIT = 4;

function EvidenceMap(p: {
  snap: ShelfSnapshot;
  placed: EntityKey[];
  direct: ReturnType<typeof directCounts>;
  onInspect: (k: EntityKey) => void;
  onCompare: (k: EntityKey) => void;
}) {
  const COPY = useContext(CopyContext);
  const { snap } = p;
  const est = snap.projection!.estimates;
  const ySplit = Math.max(3, Math.ceil(p.placed.length * 0.1));

  const pts = useMemo<Pt[]>(
    () =>
      p.placed.map((k) => {
        const e = snap.entities.get(k)!;
        const s = est[k];
        const d = p.direct.get(k);
        const c = d ? d.wins + d.losses + d.ties : 0;
        const w = s.hi - s.lo;
        const wide = w >= ySplit;
        const many = c >= X_SPLIT;
        const kind: Kind = wide ? (many ? "close" : "thin") : many ? "settled" : "early";
        return { k, title: e.name, author: authorOf(e), rank: s.rank, lo: s.lo, hi: s.hi, w, c, kind };
      }),
    [p.placed, p.direct, snap.entities, est, ySplit],
  );

  const [wrapRef, size] = useChartSize<HTMLDivElement>();
  const width = size.width;
  const compact = width > 0 && width < 560;
  // Unmeasured (no layout yet) charts draw at a nominal height; measured ones fill the plot.
  const H = size.height > 0 ? Math.max(120, size.height) : compact ? 320 : 420;
  const m = { l: compact ? 36 : 48, r: 14, t: 14, b: 44 };
  const iw = Math.max(10, width - m.l - m.r);
  const ih = Math.max(10, H - m.t - m.b);
  const maxC = Math.max(...pts.map((d) => d.c), 0);
  const maxW = Math.max(...pts.map((d) => d.w), 0);
  const xMax = Math.max(8, maxC + 1);
  const yMax = Math.max(ySplit + 2, maxW + 1);
  const sx = (v: number) => m.l + (v / xMax) * iw;
  const sy = (v: number) => m.t + ih - (v / yMax) * ih;
  const xTicks = niceTicks(xMax, compact ? 5 : 8);
  const yTicks = niceTicks(yMax, ih < 160 ? 3 : 5);

  const xy = useMemo(
    () =>
      pts.map((d) => ({
        x: sx(clamp(d.c + jitter(d.k, 1) * 0.32, 0, xMax)),
        y: sy(clamp(d.w + jitter(d.k, 7) * 0.3, 0, yMax)),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pts, width, H, xMax, yMax],
  );

  const dense = pts.length > 300;
  const r = dense ? 2.6 : compact ? 3.4 : 4.4;

  // canvas layer for dense sets, sized in device pixels; redrawn in the new palette on a theme change
  const canvas = useRef<HTMLCanvasElement>(null);
  const { resolved: theme } = useTheme();
  useEffect(() => {
    const cv = canvas.current;
    if (!dense || !cv || !width) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(H * dpr);
    const g = cv.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, H);
    // A canvas cannot resolve var(): read the palette's actual values once per redraw.
    const css = getComputedStyle(cv);
    for (const kind of KINDS) {
      g.fillStyle = css.getPropertyValue(`--chart-${kind}`).trim() || "gray";
      g.globalAlpha = kind === "thin" || kind === "close" ? 0.85 : 0.7;
      g.beginPath();
      pts.forEach((d, i) => {
        if (d.kind !== kind) return;
        g.moveTo(xy[i].x + r, xy[i].y);
        g.arc(xy[i].x, xy[i].y, r, 0, Math.PI * 2);
      });
      g.fill();
    }
  }, [dense, pts, xy, width, H, r, theme]);

  // hover / pin
  const [hover, setHover] = useState<number | null>(null);
  const hideT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastType = useRef("mouse");
  const svg = useRef<SVGSVGElement>(null);
  const cancelHide = () => {
    if (hideT.current) clearTimeout(hideT.current);
    hideT.current = null;
  };
  const scheduleHide = () => {
    cancelHide();
    hideT.current = setTimeout(() => setHover(null), 220);
  };
  useEffect(() => cancelHide, []);
  // Escape puts the card away before it leaves focus mode. On document, after any dialog's capture
  // listener and before the frame's on window.
  const open = hover != null;
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancelHide();
      setHover(null);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open]);

  const nearest = (e: { clientX: number; clientY: number }) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box) return null;
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    let best = -1;
    let bd = (lastType.current === "mouse" ? 14 : 24) ** 2;
    for (let i = 0; i < xy.length; i++) {
      const dx = xy[i].x - px;
      const dy = xy[i].y - py;
      const dd = dx * dx + dy * dy;
      if (dd < bd) (bd = dd), (best = i);
    }
    return best < 0 ? null : best;
  };

  // outlier labels: widest ranges among the thin-evidence items
  const labels = useMemo(() => {
    const idx = pts
      .map((d, i) => ({ d, i }))
      .filter(({ d }) => d.kind === "thin")
      .sort((a, b) => b.d.w - a.d.w)
      .slice(0, compact || H < 260 ? 3 : 5)
      .sort((a, b) => xy[a.i].y - xy[b.i].y);
    let lastY = -99;
    return idx.map(({ d, i }) => {
      const y = Math.max(xy[i].y + 4, lastY + 13);
      lastY = y;
      const right = xy[i].x < width * 0.62;
      return { i, text: short(d.title, compact ? 18 : 28), y, x: xy[i].x + (right ? 9 : -9), anchor: right ? "start" : "end" } as const;
    });
  }, [pts, xy, width, H, compact]);

  const counts = useMemo(() => {
    const c: Record<Kind, number> = { thin: 0, close: 0, settled: 0, early: 0 };
    for (const d of pts) c[d.kind]++;
    return c;
  }, [pts]);

  const hp = hover != null ? pts[hover] : null;
  const hxy = hover != null ? xy[hover] : null;
  const hEntity = hp ? snap.entities.get(hp.k) : null;
  const CARD = Math.min(256, Math.max(180, width - 8));
  const cardLeft = hxy ? (hxy.x + 16 + CARD > width ? Math.max(0, hxy.x - 16 - CARD) : hxy.x + 16) : 0;
  const cardTop = hxy ? clamp(hxy.y - 36, 0, Math.max(0, H - 168)) : 0;

  const legend = (
    <div className="ins-legend">
      <span>
        <i style={{ background: KIND_COLOR.thin }} />
        Little evidence <em className="faint num">{counts.thin}</em>
        <small className="faint">few comparisons, wide range</small>
      </span>
      <span>
        <i style={{ background: KIND_COLOR.close }} />
        Genuinely close <em className="faint num">{counts.close}</em>
        <small className="faint">many comparisons, still wide</small>
      </span>
      <span>
        <i style={{ background: KIND_COLOR.settled }} />
        Settled <em className="faint num">{counts.settled + counts.early}</em>
        <small className="faint">narrow range</small>
      </span>
    </div>
  );

  return (
    <ChartFrame
      title={COPY.title("uncertainty", null)}
      controls={() => legend}
      table={(close) => <EvidenceTable pts={pts} onInspect={(k) => (close(), p.onInspect(k))} onCompare={(k) => (close(), p.onCompare(k))} />}
    >
    <div className="ins-frame">
      <div className="ins-plot ins-chart" ref={wrapRef} data-testid="ins-plot">
        {width > 0 && (
          <>
            {dense && <canvas ref={canvas} className="ins-canvas" style={{ width, height: H }} aria-hidden />}
            <svg ref={svg} width={width} height={H} role="img" aria-label={COPY.scatterLabel(pts.length)} className="ins-svg">
              {/* quadrant tints */}
              <rect x={m.l} y={m.t} width={Math.max(0, sx(X_SPLIT) - m.l)} height={Math.max(0, sy(ySplit) - m.t)} style={{ fill: KIND_COLOR.thin }} opacity={0.06} />
              <rect x={sx(X_SPLIT)} y={m.t} width={Math.max(0, m.l + iw - sx(X_SPLIT))} height={Math.max(0, sy(ySplit) - m.t)} style={{ fill: KIND_COLOR.close }} opacity={0.06} />
              {/* grid + axes */}
              {yTicks.map((v) => (
                <g key={`y${v}`}>
                  <line x1={m.l} x2={m.l + iw} y1={sy(v)} y2={sy(v)} className="ins-grid" />
                  <text x={m.l - 8} y={sy(v) + 3.5} textAnchor="end" className="ins-tick">
                    {v}
                  </text>
                </g>
              ))}
              {xTicks.map((v) => (
                <g key={`x${v}`}>
                  <line x1={sx(v)} x2={sx(v)} y1={m.t + ih} y2={m.t + ih + 4} className="ins-axis" />
                  <text x={sx(v)} y={m.t + ih + 17} textAnchor="middle" className="ins-tick">
                    {v}
                  </text>
                </g>
              ))}
              <line x1={m.l} x2={m.l + iw} y1={m.t + ih} y2={m.t + ih} className="ins-axis" />
              <line x1={m.l} x2={m.l} y1={m.t} y2={m.t + ih} className="ins-axis" />
              <text x={m.l + iw / 2} y={H - 6} textAnchor="middle" className="ins-axis-title">
                Direct comparisons →
              </text>
              <text transform={`translate(11 ${m.t + ih / 2}) rotate(-90)`} textAnchor="middle" className="ins-axis-title">
                {compact || ih < 200 ? "Rank range →" : "Width of 90% rank range →"}
              </text>
              {/* quadrant split lines + labels */}
              <line x1={sx(X_SPLIT)} x2={sx(X_SPLIT)} y1={m.t} y2={m.t + ih} className="ins-split" />
              <line x1={m.l} x2={m.l + iw} y1={sy(ySplit)} y2={sy(ySplit)} className="ins-split" />
              <text x={m.l + 8} y={m.t + 15} className="ins-quad" style={{ fill: KIND_COLOR.thin }}>
                needs evidence
              </text>
              <text x={m.l + iw - 8} y={m.t + 15} textAnchor="end" className="ins-quad" style={{ fill: KIND_COLOR.close }}>
                well-compared but close
              </text>
              <text x={m.l + iw - 8} y={m.t + ih - 8} textAnchor="end" className="ins-quad">
                settled
              </text>
              {!compact && (
                <text x={m.l + 8} y={m.t + ih - 8} className="ins-quad">
                  clear from few votes
                </text>
              )}
              {/* points (svg mode) */}
              {!dense &&
                pts.map((d, i) => (
                  <circle key={d.k} cx={xy[i].x} cy={xy[i].y} r={r} style={{ fill: KIND_COLOR[d.kind] }} opacity={d.kind === "early" || d.kind === "settled" ? 0.7 : 0.9} className="ins-dot" />
                ))}
              {/* labels */}
              {labels.map((l) => (
                <g key={l.i} className="ins-label" pointerEvents="none">
                  <line x1={xy[l.i].x} y1={xy[l.i].y} x2={l.x} y2={l.y - 3.5} />
                  <text x={l.x + (l.anchor === "start" ? 2 : -2)} y={l.y} textAnchor={l.anchor}>
                    {l.text}
                  </text>
                </g>
              ))}
              {hxy && hp && (
                <g pointerEvents="none">
                  <circle cx={hxy.x} cy={hxy.y} r={r + 5} fill="none" style={{ stroke: KIND_COLOR[hp.kind] }} strokeOpacity={0.5} />
                  <circle cx={hxy.x} cy={hxy.y} r={r + 1.5} style={{ fill: KIND_COLOR[hp.kind], stroke: "var(--chart-outline)" }} strokeWidth={1.5} />
                </g>
              )}
              {/* hit layer */}
              <rect
                x={m.l}
                y={m.t}
                width={iw}
                height={ih}
                fill="transparent"
                data-testid="ins-hit"
                style={{ cursor: hover != null ? "pointer" : "default", touchAction: "manipulation" }}
                onPointerDown={(e) => {
                  lastType.current = e.pointerType || "mouse";
                  if (e.pointerType !== "mouse") {
                    cancelHide();
                    setHover(nearest(e));
                  }
                }}
                onPointerMove={(e) => {
                  lastType.current = e.pointerType || "mouse";
                  if (e.pointerType !== "mouse") return;
                  const n = nearest(e);
                  if (n != null) (cancelHide(), setHover(n));
                  else if (hover != null) scheduleHide();
                }}
                onPointerLeave={(e) => e.pointerType === "mouse" && scheduleHide()}
                onClick={(e) => {
                  if (lastType.current !== "mouse") return;
                  const n = nearest(e);
                  if (n != null) p.onInspect(pts[n].k);
                }}
              />
            </svg>
            {hp && hEntity && (
              <div className="ins-tip" style={{ left: cardLeft, top: cardTop, width: CARD }} onPointerEnter={cancelHide} onPointerLeave={scheduleHide} role="group" aria-label={`${hp.title} details`}>
                <div className="ins-tip-top">
                  <EntityCover entity={hEntity} width={38} />
                  <div>
                    <b>{hp.title}</b>
                    {hp.author && <span className="faint">{hp.author}</span>}
                  </div>
                </div>
                <dl className="num">
                  <div>
                    <dt>Rank</dt>
                    <dd>#{hp.rank}</dd>
                  </div>
                  <div>
                    <dt>90% range</dt>
                    <dd>
                      {hp.lo}–{hp.hi}
                    </dd>
                  </div>
                  <div>
                    <dt>Compared</dt>
                    <dd>{hp.c}×</dd>
                  </div>
                </dl>
                <div className="ins-tip-actions">
                  <button className="btn small primary" onClick={() => p.onCompare(hp.k)}>
                    {COPY.compareThis}
                  </button>
                  <button className="btn small quiet" onClick={() => p.onInspect(hp.k)}>
                    Details
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

    </div>
    </ChartFrame>
  );
}

function EvidenceTable(p: { pts: Pt[]; onInspect: (k: EntityKey) => void; onCompare: (k: EntityKey) => void }) {
  const COPY = useContext(CopyContext);
  type Col = "rank" | "title" | "c" | "w";
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ col: Col; dir: 1 | -1 }>({ col: "rank", dir: 1 });
  const [limit, setLimit] = useState(40);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle ? p.pts.filter((d) => d.title.toLowerCase().includes(needle) || d.author.toLowerCase().includes(needle)) : p.pts.slice();
    const val = (d: Pt) => (sort.col === "rank" ? d.rank : sort.col === "c" ? d.c : sort.col === "w" ? d.w : d.title.toLowerCase());
    list.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : a.rank - b.rank) * sort.dir;
    });
    return list;
  }, [p.pts, q, sort]);
  const head = (col: Col, label: string, cls?: string) => (
    <th scope="col" aria-sort={sort.col === col ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className={cls}>
      <button onClick={() => setSort((s) => (s.col === col ? { col, dir: (s.dir * -1) as 1 | -1 } : { col, dir: col === "title" || col === "rank" ? 1 : -1 }))}>
        {label}
        {sort.col === col ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
      </button>
    </th>
  );
  return (
    <div className="ins-table">
      <input className="input" type="search" placeholder={COPY.tablePlaceholder} aria-label={COPY.tableSearch} value={q} onChange={(e) => (setQ(e.target.value), setLimit(40))} />
      <div className="ins-table-scroll" role="region" aria-label="Uncertainty table rows" tabIndex={0}>
        <table className="num">
          <thead>
            <tr>
              {head("rank", "Rank", "r")}
              {head("title", "Title")}
              {head("c", "Comparisons", "r")}
              {head("w", "90% range", "r")}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((d) => (
              <tr key={d.k}>
                <td className="r">{d.rank}</td>
                <td>
                  <button className="ins-link" onClick={() => p.onInspect(d.k)}>
                    {d.title}
                  </button>
                  <i className="ins-kind" style={{ background: KIND_COLOR[d.kind] }} title={d.kind === "thin" ? "Little evidence" : d.kind === "close" ? "Genuinely close" : "Settled"} />
                </td>
                <td className="r">{d.c}</td>
                <td className="r">
                  {d.lo}–{d.hi} <span className="faint">({d.w})</span>
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={4} className="faint">
                  {COPY.noMatch}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <button className="btn small" onClick={() => setLimit((l) => l + 60)}>
          Show more ({(rows.length - limit).toLocaleString()} left)
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ search shared by Race and Ribbon

function useFind(snap: ShelfSnapshot, placed: EntityKey[]) {
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return placed;
    return placed.filter((k) => {
      const e = snap.entities.get(k);
      return e ? `${e.name} ${e.authors.join(" ")}`.toLowerCase().includes(needle) : false;
    });
  }, [q, placed, snap.entities]);
  return { q, setQ, rows };
}

function FindInput(p: { value: string; onChange: (v: string) => void }) {
  const COPY = useContext(CopyContext);
  return <input className="input ins-find" type="search" placeholder={COPY.find} aria-label={COPY.find} value={p.value} autoComplete="off" onChange={(e) => p.onChange(e.target.value)} data-shelf-search />;
}

// ------------------------------------------------------------------ 2. top-N race

/** Space a Race page reserves above and between its rows: the axis and the cutoff line. */
const RACE_AXIS = 22;
const RACE_CUT = 22;

function Race(p: {
  snap: ShelfSnapshot;
  placed: EntityKey[];
  topN: number;
  onInspect: (k: EntityKey) => void;
  onCompare: (k: EntityKey) => void;
  onSettle: () => void;
}) {
  const COPY = useContext(CopyContext);
  const { snap, topN } = p;
  const est = snap.projection!.estimates;
  const locked = p.placed.filter((k) => est[k].pTop >= 0.9).length;
  const open = p.placed.filter((k) => est[k].pTop > 0.1 && est[k].pTop < 0.9).length;
  const state = (v: number) => (v >= 0.9 ? "in" : v > 0.1 ? "open" : "out");
  const standing = { in: "likely in", open: "contested", out: "long shot" };
  const chance = (v: number) => (v >= 0.995 ? "100%" : v <= 0.005 ? "0%" : `${Math.round(v * 100)}%`);
  const find = useFind(snap, p.placed);
  const [plotRef, size] = useChartSize<HTMLDivElement>();
  const per = rowsFit(size.height, RACE_AXIS + RACE_CUT);
  const pg = usePage(find.rows.length, per);
  const rows = find.rows.slice(pg.start, pg.end);

  const summary = (
    <p className="ins-race-sum">
      <b className="num">{locked}</b> {COPY.certain(locked)} all but certain to make it, <b className="num ins-open">{open}</b> {open === 1 ? "is" : "are"} still contesting the last places.
    </p>
  );
  const legend = (
    <p className="ins-foot faint">
      <span className="ins-sw ins-in" /> likely in <span className="ins-sw ins-open-sw" /> contested (10–90%) <span className="ins-sw ins-out" /> long shot
    </p>
  );

  return (
    <ChartFrame
      title={COPY.title("top", topN)}
      controls={() => (
        <>
          {summary}
          {/* Before the search, so opening the sheet does not raise the keyboard. */}
          <button className="btn primary small" onClick={p.onSettle}>
            Settle my top {topN}
          </button>
          <FindInput value={find.q} onChange={(v) => (find.setQ(v), pg.go(0))} />
          {legend}
        </>
      )}
      table={(close) => (
        <DataTable caption={COPY.captions.top(topN)} head={["Title", "Rank", "Chance", "Standing"]}>
          {find.rows.map((k) => (
            <tr key={k}>
              <th scope="row">
                <button className="ins-link" onClick={() => (close(), p.onInspect(k))}>
                  {snap.entities.get(k)!.name}
                </button>
              </th>
              <td>{est[k].rank}</td>
              <td>{chance(est[k].pTop)}</td>
              <td>{standing[state(est[k].pTop)]}</td>
            </tr>
          ))}
        </DataTable>
      )}
    >
    <div className="ins-frame">
      <div className="ins-plot" ref={plotRef} data-testid="ins-plot">
        <div className="ins-race" role="list" aria-label={`Probability of finishing in the top ${topN}`}>
          <div className="ins-race-axis" aria-hidden>
            <span />
            <span />
            <span />
            <div className="ins-race-scale">
              {[0, 25, 50, 75, 100].map((t) => (
                <i key={t} style={{ left: `${t}%` }}>
                  {t}%
                </i>
              ))}
            </div>
            <span />
          </div>
          {rows.map((k, i) => {
            const e = snap.entities.get(k)!;
            const s = est[k];
            const st = state(s.pTop);
            const next = find.rows[pg.start + i + 1];
            const cut = s.rank <= topN && next != null && est[next].rank > topN;
            return (
              <div key={k} role="listitem">
                <div className={`ins-race-row ${st}`}>
                  <span className="ins-race-rank num">{s.rank}</span>
                  <EntityCover entity={e} width={22} />
                  <button className="ins-race-title" onClick={() => p.onInspect(k)} title={e.name}>
                    {e.name}
                  </button>
                  <div className="ins-race-track" onClick={() => p.onInspect(k)}>
                    <span className="ins-race-band" />
                    <span className="ins-race-fill" style={{ width: `${Math.max(0.6, s.pTop * 100)}%` }} />
                  </div>
                  <span className="ins-race-p num">
                    {st === "open" && (
                      <button className="ins-race-cmp" onClick={() => p.onCompare(k)} aria-label={`Compare ${e.name}`}>
                        Compare
                      </button>
                    )}
                    {chance(s.pTop)}
                  </span>
                </div>
                {cut && (
                  <div className="ins-cutoff" aria-label={`Top ${topN} cutoff`}>
                    <span>Top {topN} ends here</span>
                  </div>
                )}
              </div>
            );
          })}
          {!rows.length && <p className="faint ins-none">{COPY.noMatch}</p>}
        </div>
      </div>
      <div className="ins-foot-row">
        <span className="ins-spacer" />
        <Pager label="Top N pages" total={find.rows.length} {...pg} />
      </div>
    </div>
    </ChartFrame>
  );
}

// ------------------------------------------------------------------ 3. loops

function Loops(p: { snap: ShelfSnapshot; activeSet: Set<string>; onInspect: (k: EntityKey) => void; onCompare: (k: EntityKey) => void; onMore: () => void }) {
  const COPY = useContext(CopyContext);
  const { snap } = p;
  const loops = useMemo(() => {
    const found = findLoops(majorityEdges(snap.state.judgments, p.activeSet));
    return found.filter((l) => l.keys.every((k) => snap.entities.has(k))).sort((a, b) => b.strength - a.strength);
  }, [snap.state.judgments, snap.entities, p.activeSet]);
  if (!loops.length) return <Empty text={COPY.noLoops} label="Compare" onClick={p.onMore} />;
  return <LoopView loops={loops} snap={snap} onInspect={p.onInspect} onCompare={p.onCompare} />;
}

function LoopView(p: { loops: Loop[]; snap: ShelfSnapshot; onInspect: (k: EntityKey) => void; onCompare: (k: EntityKey) => void }) {
  const COPY = useContext(CopyContext);
  const { loops, snap } = p;
  const [at, setAt] = useState(0);
  const cur = Math.min(at, loops.length - 1);
  const loop = loops[cur];
  const [hot, setHot] = useState<number | null>(null);
  const [plotRef, size] = useChartSize<HTMLDivElement>();
  const ring = size.width > 0 && size.height > 0 ? Math.max(120, Math.floor(Math.min(size.width, size.height))) : 260;
  const go = (i: number) => (setAt(clamp(i, 0, loops.length - 1)), setHot(null));
  const name = (k: EntityKey) => snap.entities.get(k)!.name;

  return (
    <ChartFrame
      title={COPY.title("loops", null)}
      controls={(close) => (
        <div className="ins-loop-body">
          <button className="btn small" onClick={() => p.onCompare(loop.keys[0])}>
            Revisit
          </button>
          <LoopText loop={loop} snap={snap} hot={hot} setHot={setHot} onInspect={(k) => (close(), p.onInspect(k))} />
        </div>
      )}
      table={(close) => (
        <DataTable caption={COPY.captions.loops} head={["Winner", "Loser", "Score", "Loop"]}>
          {loops.flatMap((l, i) =>
            l.edges.map((e) => (
              <tr key={`${i}:${e.from}:${e.to}`}>
                <th scope="row">
                  <button className="ins-link" onClick={() => (close(), p.onInspect(e.from))}>
                    {name(e.from)}
                  </button>
                </th>
                <td>
                  <button className="ins-link" onClick={() => (close(), p.onInspect(e.to))}>
                    {name(e.to)}
                  </button>
                </td>
                <td>{score(e)}</td>
                <td>{i + 1}</td>
              </tr>
            )),
          )}
        </DataTable>
      )}
    >
    <div className="ins-frame">
      <div className="ins-plot ins-loop-stage" ref={plotRef} data-testid="ins-plot">
        <LoopRing key={loop.keys.join(">")} loop={loop} snap={snap} size={ring} hot={hot} setHot={setHot} onInspect={p.onInspect} />
      </div>
      <div className="ins-foot-row">
        <span className="ins-spacer" />
        <nav className="ins-pager" aria-label="Loop pages">
          <button className="btn small" disabled={cur === 0} onClick={() => go(cur - 1)}>
            Previous
          </button>
          <span className="faint num" aria-live="polite">
            Loop {cur + 1} of {loops.length}
          </span>
          <button className="btn small" disabled={cur >= loops.length - 1} onClick={() => go(cur + 1)}>
            Next
          </button>
        </nav>
      </div>
    </div>
    </ChartFrame>
  );
}

const score = (edge: Loop["edges"][number]) => {
  const total = edge.seqs.length;
  return `${(total + edge.margin) / 2}–${(total - edge.margin) / 2}`;
};

function LoopText(p: { loop: Loop; snap: ShelfSnapshot; hot: number | null; setHot: (i: number | null) => void; onInspect: (k: EntityKey) => void }) {
  const name = (k: EntityKey) => p.snap.entities.get(k)?.name ?? k;
  const wasClose = p.loop.edges.every((e) => e.margin === 1);
  return (
    <>
      <ol className="ins-loop-text">
        {p.loop.edges.map((e, i) => (
          <li key={i} onMouseEnter={() => p.setHot(i)} onMouseLeave={() => p.setHot(null)} className={p.hot === i ? "hot" : ""}>
            <b>{short(name(e.from), 34)}</b> <span className="faint">beat</span> {short(name(e.to), 34)} <span className="num faint">({score(e)})</span>
          </li>
        ))}
      </ol>
      <p className="faint ins-loop-note">{wasClose ? "Every link is a single-vote edge — one more comparison could untangle it." : "Some links are firmer than others; the weakest is the one to revisit."}</p>
    </>
  );
}

function LoopRing(p: { loop: Loop; snap: ShelfSnapshot; size: number; hot: number | null; setHot: (i: number | null) => void; onInspect: (k: EntityKey) => void }) {
  const COPY = useContext(CopyContext);
  const { loop, snap, hot, setHot } = p;
  const n = loop.keys.length;
  const S = 260;
  const C = S / 2;
  const R = n > 6 ? 98 : 90;
  const cw = clamp(54 - n * 4.5, 20, 42);
  const ch = cw * 1.5;
  const step = (Math.PI * 2) / n;
  const ang = (i: number) => -Math.PI / 2 + i * step;
  const pos = (a: number, rad = R) => [C + Math.cos(a) * rad, C + Math.sin(a) * rad] as const;
  const pad = (Math.max(cw, ch) / 2 + 4) / R;
  const arcs = loop.edges.map((e, i) => {
    const a0 = ang(i) + pad * (n === 3 ? 0.9 : 1);
    const a1 = ang(i + 1) - pad * (n === 3 ? 1.0 : 1.1);
    const ok = a1 > a0 + 0.05;
    const [x0, y0] = pos(a0);
    const [x1, y1] = pos(a1);
    const [mx, my] = pos((a0 + a1) / 2, R + (n === 3 ? 22 : 18));
    return { e, ok, d: ok ? `M${x0.toFixed(1)} ${y0.toFixed(1)} A${R} ${R} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}` : "", mx, my, label: score(e) };
  });
  const uid = loop.keys.join("").replace(/[^a-z0-9]/gi, "").slice(0, 24);

  return (
    <article className="ins-loop" aria-label={`${n} ${COPY.loopKind(n)}`}>
      <div className="ins-ring" style={{ width: p.size, height: p.size }} data-testid="ins-ring">
        <svg viewBox={`0 0 ${S} ${S}`} className="ins-ring-svg" aria-hidden>
          <defs>
            <marker id={`ah-${uid}`} viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0 0.8 L7 4 L0 7.2 z" style={{ fill: "var(--chart-settled)" }} />
            </marker>
            <marker id={`ah-hot-${uid}`} viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0 0.8 L7 4 L0 7.2 z" style={{ fill: "var(--accent)" }} />
            </marker>
          </defs>
          <circle cx={C} cy={C} r={R} className="ins-ring-guide" />
          {arcs.map((a, i) =>
            a.ok ? (
              <g key={i} className={`ins-arc ${hot === i ? "hot" : hot != null ? "dim" : ""}`}>
                <path d={a.d} markerEnd={`url(#ah-${hot === i ? "hot-" : ""}${uid})`} />
              </g>
            ) : null,
          )}
          {arcs.map((a, i) => (
            <g key={`l${i}`} className={`ins-arc-label ${hot === i ? "hot" : hot != null ? "dim" : ""}`} transform={`translate(${a.mx.toFixed(1)} ${a.my.toFixed(1)})`}>
              <rect x={-14} y={-8} width={28} height={16} rx={8} />
              <text y={3.5} textAnchor="middle">
                {a.label}
              </text>
            </g>
          ))}
        </svg>
        {loop.keys.map((k, i) => {
          const [x, y] = pos(ang(i));
          const e = snap.entities.get(k)!;
          const incident = hot != null && (hot === i || (hot + 1) % n === i);
          return (
            <button
              key={k}
              className={`ins-node ${incident ? "hot" : ""}`}
              style={{ left: `${(x / S) * 100}%`, top: `${(y / S) * 100}%`, width: `${(cw / S) * 100}%` } as CSSProperties}
              onClick={() => p.onInspect(k)}
              onMouseEnter={() => setHot(i)}
              onMouseLeave={() => setHot(null)}
              onFocus={() => setHot(i)}
              onBlur={() => setHot(null)}
              aria-label={`${e.name}: open details`}
              title={e.name}
            >
              <EntityCover entity={e} width="100%" />
            </button>
          );
        })}
        <div className="ins-ring-mid" aria-hidden>
          <span className="serif">{n}</span>
          <small>{COPY.loopKind(n)}</small>
        </div>
      </div>
    </article>
  );
}

// ------------------------------------------------------------------ 4. rank-range ribbon

/** Space a Ribbon page reserves above its rows for the axis. */
const RIB_AXIS = 22;

function Ribbon(p: { snap: ShelfSnapshot; placed: EntityKey[]; onInspect: (k: EntityKey) => void }) {
  const COPY = useContext(CopyContext);
  const { snap } = p;
  const est = snap.projection!.estimates;
  // The axis always spans every ranked item, whatever page or search is showing.
  const N = p.placed.length;
  const find = useFind(snap, p.placed);
  const [plotRef, size] = useChartSize<HTMLDivElement>();
  const per = rowsFit(size.height, RIB_AXIS);
  const pg = usePage(find.rows.length, per);
  const rows = find.rows.slice(pg.start, pg.end);
  const pct = (v: number) => `${(v / N) * 100}%`;
  const ticks = useMemo(() => {
    const t = niceTicks(N, 5).filter((v) => v >= 1);
    return t.length && t[0] !== 1 ? [1, ...t] : t;
  }, [N]);
  const used = useMemo(() => {
    const s = new Set<Tier>();
    for (const k of p.placed) {
      const t = snap.state.tiers.get(k);
      if (t) s.add(t);
    }
    return (["S", "A", "B", "C", "D", "F"] as Tier[]).filter((t) => s.has(t));
  }, [p.placed, snap.state.tiers]);

  const legend =
    used.length > 0 ? (
      <div className="ins-rib-legend faint">
        Coloured by your tier:
        {used.map((t) => (
          <span key={t} className={`tier-chip t-${t}`} style={{ width: 18, height: 18, fontSize: 11, borderRadius: 4 }}>
            {t}
          </span>
        ))}
        <span className="ins-rib-none" /> no tier
      </div>
    ) : null;

  return (
    <ChartFrame
      title={COPY.title("ranges", null)}
      controls={() => (
        <>
          <FindInput value={find.q} onChange={(v) => (find.setQ(v), pg.go(0))} />
          {legend}
        </>
      )}
      table={(close) => (
        <DataTable caption={COPY.captions.ranges} head={["Title", "Rank", "90% range", "Your tier"]}>
          {find.rows.map((k) => (
            <tr key={k}>
              <th scope="row">
                <button className="ins-link" onClick={() => (close(), p.onInspect(k))}>
                  {snap.entities.get(k)!.name}
                </button>
              </th>
              <td>{est[k].rank}</td>
              <td>
                {est[k].lo}–{est[k].hi}
              </td>
              <td>{snap.state.tiers.get(k) ?? "no tier"}</td>
            </tr>
          ))}
        </DataTable>
      )}
    >
    <div className="ins-frame">
      <div className="ins-plot" ref={plotRef} data-testid="ins-plot">
        <div className="ins-rib">
          <div className="ins-rib-row ins-rib-axis" aria-hidden>
            <span />
            <span />
            <div className="ins-rib-track">
              {ticks.map((v) => (
                <i key={v} style={{ left: pct(v - 0.5) }}>
                  {v}
                </i>
              ))}
            </div>
            <span />
          </div>
          {rows.map((k) => {
            const e = snap.entities.get(k)!;
            const s = est[k];
            const t = snap.state.tiers.get(k);
            return (
              <button key={k} className="ins-rib-row" onClick={() => p.onInspect(k)} title={`${e.name} · rank ${s.rank} · 90% range ${s.lo}–${s.hi}`} style={{ "--tc": t ? `var(--t-${t})` : "var(--chart-early)" } as CSSProperties}>
                <span className="num faint ins-rib-rank">{s.rank}</span>
                <span className="ins-rib-title">{e.name}</span>
                <span className="ins-rib-track">
                  <span className="ins-rib-bar" style={{ left: pct(s.lo - 1), width: `max(3px, ${((s.hi - s.lo + 1) / N) * 100}%)` }} />
                  <span className="ins-rib-dot" style={{ left: pct(s.rank - 0.5) }} />
                </span>
                <span className="num faint ins-rib-range">
                  {s.lo}–{s.hi}
                </span>
              </button>
            );
          })}
          {!rows.length && <p className="faint ins-none">{COPY.noMatch}</p>}
        </div>
      </div>
      <div className="ins-foot-row">
        <span className="ins-spacer" />
        <Pager label="Range pages" total={find.rows.length} {...pg} />
      </div>
    </div>
    </ChartFrame>
  );
}
