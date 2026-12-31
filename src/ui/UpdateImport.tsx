"use client";
// Update an imported pile from a newer version of its file: read it with the same reader, match the
// items by their keys (or by hand once, when this device doesn't have them), show what would change,
// and change it only on a yes.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, get, OfflineError, post } from "@/client/api";
import { adapterOf, keptSelection, requestRow, type ImportAdapter, type PreviewRow, type Selection } from "@/client/importAdapters";
import { copyKept, keepImport, keptImport, newSecret, rowKeys } from "@/client/importIdentity";
import { loadMe, reloadMedia } from "@/client/library";
import { reloadShelves } from "@/client/shelves";
import { shelfStore } from "@/client/store";
import { rowLabel, type RefreshPreview, type RowLabel } from "@/domain/importRefresh";
import type { ImportInfo, RefreshResult } from "@/server/import";
import type { ShelfPayload } from "@/server/shelves";
import { ImportSteps, useImportFlow } from "./ImportFlow";
import { uuid } from "./uuid";
import "./editor.css";
import "./import.css";

const SHOWN = 50;

type Loaded = { account: string; pile: string; name: string; info: ImportInfo; secret: CryptoKey | null; selection?: Selection };

const words = (e: unknown) => (e instanceof OfflineError ? "You appear to be offline. Try again when you're connected." : e instanceof ApiError ? e.message : "That didn't work. Try again.");

export function UpdateImport({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [me, pile] = await Promise.all([loadMe(), get<ShelfPayload>(`/api/shelves/${id}`)]);
        const importId = pile.shelf.config.importId;
        if (!me || !importId) throw new ApiError(404, "not_found", "This pile wasn't made from a file.", {});
        const [info, kept] = await Promise.all([get<ImportInfo>(`/api/imports/${importId}`), keptImport(me.account.id, importId)]);
        if (live) setLoaded({ account: me.account.id, pile: id, name: pile.shelf.name, info, secret: kept?.secret ?? null, selection: kept?.selection });
      } catch (e) {
        if (live) setError(words(e));
      }
    })();
    return () => void (live = false);
  }, [id]);
  return (
    <div className="page ed-page">
      <header className="ed-head">
        <div className="ed-head-main">
          <Link className="ed-back" href={`/s/${id}/edit`}>
            <ChevronLeft size={16} /> {loaded?.name ?? "Pile"}
          </Link>
          <h1>Update from file</h1>
        </div>
      </header>
      <div className="ed-solo">
        <div className="im">
          {error && (
            <p className="ed-error" role="alert">
              {error}
            </p>
          )}
          {loaded && <Update loaded={loaded} adapter={adapterOf(loaded.info.adapter)} />}
        </div>
      </div>
    </div>
  );
}

type Matched = { rows: PreviewRow[]; keys: string[]; secret: CryptoKey; links?: { id: number; key: string }[] };

function Update({ loaded, adapter }: { loaded: Loaded; adapter: ImportAdapter }) {
  const router = useRouter();
  const { info, pile, account } = loaded;
  const flow = useImportFlow(adapter, loaded.selection);
  const [matching, setMatching] = useState(false);
  const [matched, setMatched] = useState<Matched | null>(null);
  const [preview, setPreview] = useState<RefreshPreview | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; byHand?: boolean } | null>(null);
  const [requestId, setRequestId] = useState(uuid);
  const [keepMissing, setKeepMissing] = useState(!!adapter.keepsMissing);

  // Any change to the file or what you picked from it makes an earlier comparison out of date, and one
  // still on its way. Before paint, so that it can't clear the answer to a click made since.
  const { rows } = flow;
  const current = useRef({ rows, keepMissing });
  useLayoutEffect(() => {
    current.current = { rows, keepMissing };
    setMatching(false);
    setMatched(null);
    setPreview(null);
    setAgreed(false);
    setError(null);
  }, [rows, keepMissing]);

  // The same feed can have moved on completely since the last time.
  const sameSource = !!flow.preview?.sources?.some((s) => loaded.selection?.sources?.includes(s));
  const body = (m: Matched) => ({
    pile,
    rows: m.rows.map((r, i) => requestRow(r, m.keys[i])),
    ...(m.links ? { links: m.links } : {}),
    ...(keepMissing ? { keepMissing, ...(sameSource ? { sameSource } : {}) } : {}),
  });
  const compare = async (m: Matched) => {
    const stale = () => current.current.rows !== m.rows || current.current.keepMissing !== keepMissing;
    if (stale()) return;
    setBusy(true);
    setError(null);
    try {
      const changes = await post<RefreshPreview>(`/api/imports/${info.id}/preview`, body(m));
      if (stale()) return;
      setPreview(changes);
      setMatched(m);
      setMatching(false);
      setAgreed(false);
      setRequestId(uuid());
    } catch (e) {
      if (!stale()) setError({ text: words(e), byHand: e instanceof ApiError && e.code === "nothing_matches" && !m.links });
    } finally {
      setBusy(false);
    }
  };
  const start = async () => {
    if (!loaded.secret || !info.keyed) return setMatching(true);
    await compare({ rows, keys: await rowKeys(loaded.secret, rows.map((r) => r.identity!)), secret: loaded.secret });
  };
  const link = async (pairs: Map<number, number>) => {
    const secret = await newSecret();
    if (!secret) return setError({ text: "This browser can't match items. Open SwipeSort in a current browser over https." });
    const keys = await rowKeys(secret, rows.map((r) => r.identity!));
    await compare({ rows, keys, secret, links: [...pairs].map(([id, i]) => ({ id, key: keys[i] })) });
  };
  const apply = async () => {
    if (!matched || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const r = await post<RefreshResult>(`/api/imports/${info.id}/refresh`, { ...body(matched), digest: preview.digest, requestId, ...(info.historical ? { confirmHistorical: true } : {}) });
      await keepImport(account, info.id, { secret: matched.secret, selection: keptSelection(flow.selection, flow.preview) });
      await copyKept(account, info.id, r.copies);
      void reloadShelves();
      void reloadMedia("item", info.id);
      await shelfStore(pile).reload();
      router.push(`/s/${pile}`);
    } catch (e) {
      setError({ text: words(e) });
      if (e instanceof ApiError && e.code === "stale_preview") setPreview(null);
      setBusy(false);
    }
  };

  const changes = preview ? preview.added.length + preview.renamed.length + preview.removed.length + preview.returning.length + preview.detailed : 0;
  const needsYes = !!preview && (preview.removed.length > 0 || info.historical || !!matched?.links);
  return (
    <>
      <p className="ed-hint">Choose the newer version of the file. Items that are still in it keep their comparisons, tiers and places, even under a new name; you see every change before it happens.</p>
      <ImportSteps flow={flow} />
      {flow.preview && (
        <label className="im-check">
          <input type="checkbox" checked={keepMissing} onChange={(e) => setKeepMissing(e.target.checked)} />
          Keep items that aren&apos;t in this file
        </label>
      )}
      {flow.preview && !matching && !preview && (
        <div className="im-actions">
          {(flow.problem || error) && (
            <p className="ed-error" role="alert">
              {error?.text ?? flow.problem}{" "}
              {error?.byHand && (
                <button type="button" className="lb-link" onClick={() => (setError(null), setMatching(true))}>
                  Match them by hand
                </button>
              )}
            </p>
          )}
          <button type="button" className="btn brass" disabled={busy || !!flow.problem} onClick={() => void start()}>
            {busy ? "Comparing…" : "See what changes"}
          </button>
        </div>
      )}
      {matching && <Match info={info} rows={rows} busy={busy} error={error?.text ?? null} onDone={(pairs) => void link(pairs)} />}
      {preview && (
        <section className="im-step" aria-label="Changes">
          <h2>Changes</h2>
          {changes === 0 && <p>Nothing changes: the pile already has everything in this file.</p>}
          <Changed title="Added" rows={preview.added} />
          <Changed title="Renamed" rows={preview.renamed.map((r) => ({ name: `${label(r.from)} → ${label(r.to)}`, subtitle: null }))} />
          <Changed title="Back again" rows={preview.returning} />
          <Changed title="Gone from the file" rows={preview.removed} note="They leave the pile. What you decided about them is kept, and comes back if a later file has them." />
          <p className="faint num">{preview.unchanged.toLocaleString()} unchanged{preview.detailed > 0 && `, ${preview.detailed.toLocaleString()} of them with a new image, link or outline`}</p>
          {preview.otherPiles > 0 && <p className="ed-hint">{preview.otherPiles === 1 ? "Another pile was" : `${preview.otherPiles} other piles were`} made from this file. {preview.otherPiles === 1 ? "It stays" : "They stay"} as {preview.otherPiles === 1 ? "it is" : "they are"}.</p>}
          {needsYes && (
            <label className="im-check">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              {info.historical ? "This is a past season. Change it anyway" : preview.removed.length ? `Take ${preview.removed.length.toLocaleString()} ${preview.removed.length === 1 ? "item" : "items"} out of the pile` : "These matches are right"}
            </label>
          )}
          <div className="im-actions">
            {error && (
              <p className="ed-error" role="alert">
                {error.text}
              </p>
            )}
            <button type="button" className="btn brass" disabled={busy || (needsYes && !agreed) || changes + (matched?.links ? 1 : 0) === 0} onClick={() => void apply()}>
              {busy ? "Updating…" : "Update pile"}
            </button>
          </div>
        </section>
      )}
    </>
  );
}

const label = (r: RowLabel) => (r.subtitle ? `${r.name} (${r.subtitle})` : r.name);

function Changed({ title, rows, note }: { title: string; rows: RowLabel[]; note?: string }) {
  if (!rows.length) return null;
  return (
    <details className="im-changes" open={rows.length <= 10}>
      <summary>
        {title} <b className="num">{rows.length.toLocaleString()}</b>
      </summary>
      {note && <p className="ed-hint">{note}</p>}
      <ul>
        {rows.slice(0, SHOWN).map((r, i) => (
          <li key={i}>{label(r)}</li>
        ))}
      </ul>
      {rows.length > SHOWN && <p className="faint">and {(rows.length - SHOWN).toLocaleString()} more</p>}
    </details>
  );
}

/** Which row of the file each item is, for a pile whose keys this device doesn't have. Same name and subtitle are offered as matches; you check them. */
function Match({ info, rows, busy, error, onDone }: { info: ImportInfo; rows: PreviewRow[]; busy: boolean; error: string | null; onDone: (pairs: Map<number, number>) => void }) {
  const ids = useId();
  const guess = useMemo(() => {
    const free = new Map<string, number[]>();
    const text = (r: { name: string; subtitle: string | null }) => JSON.stringify(rowLabel(r)).toLowerCase();
    rows.forEach((r, i) => free.set(text(r), [...(free.get(text(r)) ?? []), i]));
    const pairs = new Map<number, number>();
    // Items in the pile first: one that left it earlier only takes what they don't.
    for (const r of [...info.rows].sort((a, b) => Number(a.removed) - Number(b.removed))) {
      const i = free.get(text(r))?.shift();
      if (i != null) pairs.set(r.id, i);
    }
    return pairs;
  }, [info.rows, rows]);
  const [pairs, setPairs] = useState(guess);
  const taken = new Set(pairs.values());
  const open = info.rows.filter((r) => !r.removed && !guess.has(r.id));
  const free = rows.map((r, i) => ({ r, i })).filter(({ i }) => ![...guess.values()].includes(i));
  const set = (id: number, i: number | null) =>
    setPairs((p) => {
      const next = new Map(p);
      if (i == null) next.delete(id);
      else next.set(id, i);
      return next;
    });
  return (
    <section className="im-step" aria-labelledby={ids}>
      <h2 id={ids}>Match the items</h2>
      <p className="ed-hint">This device can&apos;t tell which rows are the items already in the pile, so check them once. After this, updates here match by themselves.</p>
      <p>
        <b className="num">{guess.size.toLocaleString()}</b> matched by the same name{open.length ? `, ${open.length.toLocaleString()} to check` : ""}.
      </p>
      {open.length > 0 && (
        <ul className="im-match">
          {open.slice(0, SHOWN).map((item) => (
            <li key={item.id}>
              <span>{label(item)}</span>
              <select className="select" aria-label={`Row for ${item.name}`} value={pairs.get(item.id) ?? ""} onChange={(e) => set(item.id, e.target.value === "" ? null : Number(e.target.value))}>
                <option value="">Not in this file</option>
                {free
                  .filter(({ i }) => !taken.has(i) || pairs.get(item.id) === i)
                  .map(({ r, i }) => (
                    <option key={i} value={i}>
                      {label(r)}
                    </option>
                  ))}
              </select>
            </li>
          ))}
        </ul>
      )}
      {open.length > SHOWN && <p className="ed-hint">The other {(open.length - SHOWN).toLocaleString()} count as not in this file. You see them before anything changes.</p>}
      <div className="im-actions">
        {(error || !pairs.size) && (
          <p className="ed-error" role="alert">
            {error ?? "Match at least one item: a file with nothing in common can't update this pile."}
          </p>
        )}
        <button type="button" className="btn brass" disabled={busy || !pairs.size} onClick={() => onDone(pairs)}>
          {busy ? "Comparing…" : "See what changes"}
        </button>
      </div>
    </section>
  );
}
