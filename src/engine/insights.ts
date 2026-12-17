// Direct evidence summaries and preference loops over the sparse majority graph.

import type { Judgment } from "@/domain/events";
import { pairId } from "@/domain/events";

export type Direct = { wins: number; losses: number; ties: number; opponents: number };

export function directCounts(judgments: Judgment[], active: Set<string>): Map<string, Direct> {
  const out = new Map<string, Direct & { opp: Set<string> }>();
  const get = (k: string) => {
    let d = out.get(k);
    if (!d) out.set(k, (d = { wins: 0, losses: 0, ties: 0, opponents: 0, opp: new Set() }));
    return d;
  };
  for (const j of judgments) {
    if (!active.has(j.a) || !active.has(j.b)) continue;
    const A = get(j.a), B = get(j.b);
    A.opp.add(j.b);
    B.opp.add(j.a);
    if (j.r === "tie") (A.ties++, B.ties++);
    else if (j.r === "a") (A.wins++, B.losses++);
    else (A.losses++, B.wins++);
  }
  const res = new Map<string, Direct>();
  for (const [k, d] of out) res.set(k, { wins: d.wins, losses: d.losses, ties: d.ties, opponents: d.opp.size });
  return res;
}

export type Edge = { from: string; to: string; margin: number; seqs: number[] };

/** Strict-majority directed edges from decisive votes between active competitors. */
export function majorityEdges(judgments: Judgment[], active: Set<string>): Edge[] {
  const tally = new Map<string, { a: string; b: string; na: number; nb: number; seqs: number[] }>();
  for (const j of judgments) {
    if (j.r === "tie" || !active.has(j.a) || !active.has(j.b)) continue;
    const id = pairId(j.a, j.b);
    const [lo, hi] = j.a < j.b ? [j.a, j.b] : [j.b, j.a];
    let t = tally.get(id);
    if (!t) tally.set(id, (t = { a: lo, b: hi, na: 0, nb: 0, seqs: [] }));
    const winner = j.r === "a" ? j.a : j.b;
    if (winner === lo) t.na++;
    else t.nb++;
    t.seqs.push(j.seq);
  }
  const edges: Edge[] = [];
  for (const t of tally.values()) {
    if (t.na === t.nb) continue;
    edges.push(t.na > t.nb ? { from: t.a, to: t.b, margin: t.na - t.nb, seqs: t.seqs } : { from: t.b, to: t.a, margin: t.nb - t.na, seqs: t.seqs });
  }
  return edges;
}

export type Loop = { keys: string[]; strength: number; edges: Edge[] };

/** Directed triangles (canonical rotation) plus one shortest witness per larger loop with no triangle. */
export function findLoops(edges: Edge[], limit = 50): Loop[] {
  const out = new Map<string, Map<string, Edge>>();
  for (const e of edges) {
    if (!out.has(e.from)) out.set(e.from, new Map());
    out.get(e.from)!.set(e.to, e);
  }
  const loops = new Map<string, Loop>();
  for (const [a, ab] of out) {
    for (const [b, e1] of ab) {
      const bc = out.get(b);
      if (!bc) continue;
      for (const [c, e2] of bc) {
        if (c === a) continue;
        const e3 = out.get(c)?.get(a);
        if (!e3) continue;
        const cyc = canonical([a, b, c]);
        const id = cyc.join(">");
        if (!loops.has(id)) loops.set(id, { keys: cyc, strength: Math.min(e1.margin, e2.margin, e3.margin), edges: edgesFor(cyc, out) });
      }
    }
  }
  const triangles = [...loops.values()].sort((x, y) => y.strength - x.strength || x.keys.join().localeCompare(y.keys.join()));
  const inTriangle = new Set(triangles.flatMap((l) => l.keys));
  const longer: Loop[] = [];
  for (const comp of scc(out)) {
    if (comp.length < 4 || comp.some((k) => inTriangle.has(k))) continue;
    const cyc = shortestCycle(comp, out);
    if (cyc) {
      const c = canonical(cyc);
      const es = edgesFor(c, out);
      longer.push({ keys: c, strength: Math.min(...es.map((e) => e.margin)), edges: es });
    }
  }
  return [...triangles, ...longer].slice(0, limit);
}

function canonical(cyc: string[]): string[] {
  let m = 0;
  cyc.forEach((k, i) => (k < cyc[m] ? (m = i) : null));
  return [...cyc.slice(m), ...cyc.slice(0, m)];
}

function edgesFor(cyc: string[], out: Map<string, Map<string, Edge>>): Edge[] {
  return cyc.map((k, i) => out.get(k)!.get(cyc[(i + 1) % cyc.length])!);
}

function scc(out: Map<string, Map<string, Edge>>): string[][] {
  let index = 0;
  const idx = new Map<string, number>(), low = new Map<string, number>(), on = new Set<string>();
  const stack: string[] = [];
  const comps: string[][] = [];
  const nodes = new Set<string>();
  for (const [a, m] of out) {
    nodes.add(a);
    for (const b of m.keys()) nodes.add(b);
  }
  // Iterative Tarjan.
  for (const root of nodes) {
    if (idx.has(root)) continue;
    const work: { v: string; it: Iterator<string> }[] = [];
    const visit = (v: string) => {
      idx.set(v, index);
      low.set(v, index++);
      stack.push(v);
      on.add(v);
      work.push({ v, it: (out.get(v)?.keys() ?? [][Symbol.iterator]()) as Iterator<string> });
    };
    visit(root);
    while (work.length) {
      const top = work[work.length - 1];
      const n = top.it.next();
      if (!n.done) {
        const w = n.value;
        if (!idx.has(w)) visit(w);
        else if (on.has(w)) low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].v;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!));
      }
      if (low.get(top.v) === idx.get(top.v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          on.delete(w);
          comp.push(w);
        } while (w !== top.v);
        comps.push(comp);
      }
    }
  }
  return comps;
}

function shortestCycle(comp: string[], out: Map<string, Map<string, Edge>>): string[] | null {
  const inComp = new Set(comp);
  let best: string[] | null = null;
  for (const start of comp.slice().sort()) {
    const prev = new Map<string, string>();
    const queue = [start];
    const seen = new Set([start]);
    let found: string | null = null;
    while (queue.length && !found) {
      const v = queue.shift()!;
      for (const w of out.get(v)?.keys() ?? []) {
        if (!inComp.has(w)) continue;
        if (w === start) {
          found = v;
          break;
        }
        if (!seen.has(w)) {
          seen.add(w);
          prev.set(w, v);
          queue.push(w);
        }
      }
    }
    if (found) {
      const path = [found];
      while (path[0] !== start) path.unshift(prev.get(path[0])!);
      if (!best || path.length < best.length) best = path;
    }
  }
  return best;
}
