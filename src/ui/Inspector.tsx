"use client";
import { ExternalLink, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { EntityKey, Tier } from "@/domain/types";
import { TIERS } from "@/domain/types";
import type { ShelfSnapshot } from "@/client/store";
import { useLibrary } from "@/client/library";
import { ItemLink } from "./Attribution";
import { EntityCover } from "./Cover";
import { copyForUnit, goneFrom, isGroup, useCopy, type UiCopy } from "./copy";
import { mediaIdOf, type MediaItem } from "@/domain/media";
import { sourceSpec, unitSpec } from "@/domain/registry";
import { useSizeClass } from "./adaptive";
import { Menu, Sheet } from "./primitives";

export type InspectorProps = {
  snap: ShelfSnapshot;
  entityKey: EntityKey;
  onClose: () => void;
  onCompare: (k: EntityKey) => void;
  onPlace: (keys: EntityKey[], pos: number) => void;
  onTier: (keys: EntityKey[], tier: Tier | null) => void;
  onExclude: (keys: EntityKey[]) => void;
  onRestore: (keys: EntityKey[]) => void;
  onInspect: (k: EntityKey) => void;
};

export function Inspector(p: InspectorProps) {
  // The permanent column needs the large class. Below it the details open over the page: a bottom
  // sheet on compact, a centred dialog on medium, a side panel from expanded.
  const size = useSizeClass();
  const copy = useCopy(p.snap);
  const body = <InspectorBody {...p} />;
  if (size !== "large")
    return (
      <Sheet open onClose={p.onClose} label={`${copy.One} details`} detent="large" placement="side">
        {body}
      </Sheet>
    );
  return (
    <aside className="inspector" aria-label={`${copy.One} details`}>
      {body}
    </aside>
  );
}

function InspectorBody(p: InspectorProps) {
  const { snap, entityKey: k } = p;
  const e = snap.entities.get(k);
  const copy = useCopy(snap);
  const lib = useLibrary();
  const [pos, setPos] = useState<string>("");
  const est = snap.projection?.estimates[k];
  const excluded = snap.state.excluded.has(k);
  const tier = snap.state.tiers.get(k) ?? null;
  const history = useMemo(() => {
    const out: { other: string; result: "win" | "loss" | "tie"; at: string }[] = [];
    const byActionSeq = new Map(snap.events.map((ev) => [ev.seq, ev.at]));
    for (const j of snap.state.judgments) {
      if (j.a !== k && j.b !== k) continue;
      const other = j.a === k ? j.b : j.a;
      const result = j.r === "tie" ? "tie" : (j.r === "a" ? j.a : j.b) === k ? "win" : "loss";
      out.push({ other, result, at: byActionSeq.get(j.seq) ?? "" });
    }
    return out.reverse();
  }, [snap.state.judgments, snap.events, k]);
  if (!e) return null;
  // Book ids only mean books on book piles: a movie's local id is never looked up in the Hardcover library.
  const books = copy.isBook ? e.bookIds.map((id) => lib.books.find((b) => b.id === id)).filter(Boolean) : [];
  const mediaId = copy.isBook ? null : mediaIdOf(k);
  const item = mediaId != null ? (snap.payload?.items?.find((i) => i.id === mediaId) ?? null) : null;
  const wins = history.filter((h) => h.result === "win").length;
  const losses = history.filter((h) => h.result === "loss").length;
  const ties = history.filter((h) => h.result === "tie").length;
  const opponents = new Set(history.map((h) => h.other)).size;
  const topN = snap.projection?.topN ?? 10;
  const N = snap.projection?.order.length ?? 0;

  return (
    <div className="insp">
      <div className="insp-head">
        <EntityCover entity={e} width={104} eager />
        <div className="insp-title">
          <h2 className="serif">{e.name}</h2>
          <p className="muted">{e.authors.join(", ")}</p>
          {copy.isBook && e.kind === "book" && books[0]?.slug && (
            <a className="faint insp-link" href={`https://hardcover.app/books/${books[0].slug}`} target="_blank" rel="noreferrer noopener">
              Hardcover <ExternalLink size={12} />
            </a>
          )}
          {item && <ItemLink item={item} className="faint insp-link" />}
        </div>
        <button className="btn quiet small icon insp-close" onClick={p.onClose} aria-label="Close details">
          <X size={16} />
        </button>
      </div>

      {item && <MediaFacts item={item} copy={copy} />}

      {copy.isBook && isGroup(e) && (
        <ol className="insp-members">
          {books.map((b) => (
            <li key={b!.id}>
              <span>{b!.title}</span>
              {b!.series[0]?.position != null && <span className="faint num">#{b!.series.find((s) => `s:${s.id}` === k)?.position ?? b!.series[0].position}</span>}
            </li>
          ))}
        </ol>
      )}

      <section className="insp-block">
        {excluded ? (
          <p className="muted">Excluded from this pile. Its comparisons are kept and count again if you restore it.</p>
        ) : est?.placed ? (
          <>
            <div className="insp-rank">
              <span className="big num">#{est.rank}</span>
              <span className="muted num">
                Estimated 90% range #{est.lo}–#{est.hi} of {N}
              </span>
            </div>
            <RangeBar lo={est.lo} hi={est.hi} rank={est.rank} N={N} />
            <p className="faint num" style={{ margin: "8px 0 0" }}>
              {Math.round(est.pTop * 100)}% chance of being in your top {topN}
            </p>
          </>
        ) : (
          <p className="muted">Not ranked yet.</p>
        )}
      </section>

      {!excluded && (
        <section className="insp-block insp-tiers">
          <div>
            <span className="eyebrow">Your tier</span>
            <Menu
              trigger={(t) => (
                <button className={`tier-chip big ${tier ? `t-${tier}` : "none"}`} {...t} aria-label={`Your tier: ${tier ?? "none"}. Change`}>
                  {tier ?? "–"}
                </button>
              )}
              items={[...TIERS.map((t) => ({ label: `${t} tier`, hint: t, onSelect: () => p.onTier([k], t) })), "sep" as const, { label: "No tier", onSelect: () => p.onTier([k], null), disabled: !tier }]}
            />
          </div>
          <div>
            <span className="eyebrow">Suggested</span>
            {est?.suggested ? (
              <span className={`tier-chip big t-${est.suggested}`} style={{ opacity: 0.85 }} title={est.boundary ? "Close to a tier boundary" : undefined}>
                {est.suggested}
              </span>
            ) : (
              <span className="faint">—</span>
            )}
          </div>
          {est?.suggested && est.suggested !== tier && (
            <button className="btn small" onClick={() => p.onTier([k], est.suggested)}>
              Use suggested tier
            </button>
          )}
          {est?.boundary && <span className="faint insp-boundary">Near a tier boundary</span>}
        </section>
      )}

      <section className="insp-block">
        <div className="insp-record num">
          <div>
            <b>{wins}</b>
            <span>wins</span>
          </div>
          <div>
            <b>{losses}</b>
            <span>losses</span>
          </div>
          <div>
            <b>{ties}</b>
            <span>ties</span>
          </div>
          <div>
            <b>{opponents}</b>
            <span>opponents</span>
          </div>
        </div>
        {history.length ? (
          <ul className="insp-history">
            {history.slice(0, 40).map((h, i) => {
              const o = snap.entities.get(h.other);
              return (
                <li key={i}>
                  <span className={`res ${h.result}`}>{h.result === "win" ? "Beat" : h.result === "loss" ? "Lost to" : "Tied"}</span>
                  <button className="linkish" onClick={() => p.onInspect(h.other)} disabled={!o}>
                    {o?.name ?? `${copy.aOne} no longer in this pile`}
                  </button>
                  <span className="faint">{h.at ? new Date(h.at).toLocaleDateString() : ""}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="faint">No direct comparisons yet.</p>
        )}
      </section>

      <div className="insp-actions">
        {excluded ? (
          <button className="btn primary" onClick={() => p.onRestore([k])}>
            Restore to this pile
          </button>
        ) : (
          <>
            <button className="btn brass" onClick={() => p.onCompare(k)} disabled={snap.active.length < 2}>
              Compare this {copy.singular}
            </button>
            <form
              className="insp-move"
              onSubmit={(ev) => {
                ev.preventDefault();
                const n = Math.round(Number(pos));
                if (n >= 1) p.onPlace([k], Math.min(n, N + 1));
                setPos("");
              }}
            >
              <input className="input" type="number" min={1} max={N + 1} placeholder="#" value={pos} onChange={(ev) => setPos(ev.target.value)} aria-label="Move to position" inputMode="numeric" />
              <button className="btn" type="submit" disabled={!pos}>
                Move
              </button>
            </form>
            <button className="btn danger" onClick={() => p.onExclude([k])}>
              Exclude from pile
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const day = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : null);

/** What the source says about a movie, show, season, episode or imported row. No ratings: comparisons stay blind. */
function MediaFacts({ item, copy }: { item: MediaItem; copy: UiCopy }) {
  const facts: [string, string][] = [];
  facts.push(["Source", item.source === "import" ? "Your imported file" : sourceSpec(item.source).label]);
  if (item.unit !== "item") {
    const { parent } = unitSpec(item.unit);
    if (item.show && parent) facts.push([copyForUnit(parent).One, item.show.name]);
    if (item.releaseYear != null) facts.push(["Released", String(item.releaseYear)]);
    facts.push([copy.times, String(item.plays)]);
    const last = day(item.lastWatched);
    if (last) facts.push([copy.last, last]);
    if (item.watchlisted) facts.push(["Watchlist", "On your watchlist"]);
  }
  if (item.removed) facts.push(["Status", goneFrom(item.source) ?? `${copy.One} removed`]);
  return (
    <dl className="insp-facts" style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "4px 12px", margin: "12px 0 0", fontSize: 13 }}>
      {facts.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt className="faint">{k}</dt>
          <dd style={{ margin: 0 }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RangeBar({ lo, hi, rank, N }: { lo: number; hi: number; rank: number; N: number }) {
  const pos = (x: number) => (N > 1 ? ((x - 1) / (N - 1)) * 100 : 50);
  return (
    <div className="range-bar" aria-hidden>
      <span className="axis" />
      <span className="band" style={{ left: `${pos(lo)}%`, width: `${Math.max(1.5, pos(hi) - pos(lo))}%` }} />
      <span className="dot" style={{ left: `${pos(rank)}%` }} />
      <span className="end l">1</span>
      <span className="end r">{N}</span>
    </div>
  );
}
