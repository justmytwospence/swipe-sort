"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Share2 } from "lucide-react";
import { ApiError, del, post } from "@/client/api";
import { platform, share } from "@/client/native";
import type { AnyPublicShelf, ShareOptions, Unit } from "@/domain/types";
import { sourceOf, sourceSpec } from "@/domain/registry";
import { copyForUnit } from "./copy";
import { PublicBody } from "./PublicShelf";
import { UnitCredit } from "./UnitCredit";
import { useInput } from "./adaptive";
import { Dialog } from "./primitives";
import "./share.css";

type Scope = "ranking" | "top" | "tiers";
type Omitted = { nonPublic: number; unplaced: number; excluded: number };
type Preview = { payload: AnyPublicShelf; digest: string; revision: number; omitted: Omitted; enabled: boolean; previewArt?: Record<string, string> };
type Done = { kind: "published" | "replaced" | "updated" | "stopped"; url: string | null };

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

/** What a shared non-book pile never shows, in the words of its source. */
function noPrivate(unit: Unit): string {
  if (unit === "item") return "Only the names and subtitles you imported are shown. Images from your file, and everything else in it, stay private.";
  const shown = unit === "season" ? "show names, season numbers" : unit === "episode" ? "episode titles, show names, season and episode numbers" : "titles, years";
  const { label, links } = sourceSpec(sourceOf(unit));
  if (links) return `Only titles${unit === "artist" ? "" : ", artists"} and your ranking are shown, with links to ${label}. When and how often you played something, and your ${label} username, stay private.`;
  return `Only ${shown} and your ranking are shown, with ${label}'s posters. Watch dates, play counts, ratings, your watchlist and your ${label} username stay private.`;
}

function describeOmitted(o: Omitted): string[] {
  const out: string[] = [];
  if (o.nonPublic) out.push(`${o.nonPublic} private or followers-only on Hardcover`);
  if (o.unplaced) out.push(`${o.unplaced} not placed yet`);
  if (o.excluded) out.push(`${o.excluded} excluded`);
  return out;
}

/** Reads previously published options back into form state, tolerating anything unexpected. */
function readOptions(current: unknown, shelfName: string, topN: number) {
  const o = (current && typeof current === "object" ? current : {}) as Partial<ShareOptions>;
  const s = o.scope;
  return {
    title: typeof o.title === "string" && o.title ? o.title : shelfName,
    showQuestion: !!o.showQuestion,
    scope: (s?.kind === "top" || s?.kind === "tiers" ? s.kind : "ranking") as Scope,
    n: s?.kind === "top" ? s.n : Math.max(1, topN),
    includeNonPublic: !!o.includeNonPublic,
  };
}

export function ShareDialog(p: { unit?: Unit; open: boolean; onClose: () => void; shelfId: string; shelfName: string; question: string; topN: number; publishing: boolean; current: { publishedAt: string; options: unknown } | null; onChanged: () => void }) {
  const words = copyForUnit(p.unit);
  const init = useRef(readOptions(p.current?.options, p.shelfName, p.topN));
  const [title, setTitle] = useState(init.current.title);
  const [showQuestion, setShowQuestion] = useState(init.current.showQuestion);
  const [scope, setScope] = useState<Scope>(init.current.scope);
  const [n, setN] = useState(init.current.n);
  const [includeNonPublic, setIncludeNonPublic] = useState(init.current.includeNonPublic);
  const [checked, setChecked] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [confirm, setConfirm] = useState<"replace" | "stop" | null>(null);
  const seq = useRef(0);

  const options = useCallback((): ShareOptions | null => {
    const t = title.trim();
    if (!t || t.length > 80) return null;
    if (scope === "top" && !(Number.isInteger(n) && n >= 1 && n <= 500)) return null;
    return { title: t, showQuestion, scope: scope === "top" ? { kind: "top", n } : { kind: scope }, includeNonPublic: words.isBook && includeNonPublic };
  }, [title, showQuestion, scope, n, includeNonPublic, words.isBook]);

  const runPreview = useCallback(async (opts: ShareOptions) => {
    const id = ++seq.current;
    setLoading(true);
    try {
      const r = await post<Preview>(`/api/shelves/${p.shelfId}/share/preview`, opts);
      if (id !== seq.current) return;
      setPreview(r);
      setError(null);
    } catch (e) {
      if (id !== seq.current) return;
      setError(e instanceof Error ? e.message : "Could not build the preview.");
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [p.shelfId]);

  // Debounced preview on any option change.
  useEffect(() => {
    if (!p.open || done) return;
    const opts = options();
    setChecked(false);
    if (!opts) {
      seq.current++;
      setPreview(null);
      setLoading(false);
      return;
    }
    const t = setTimeout(() => void runPreview(opts), 300);
    return () => clearTimeout(t);
  }, [p.open, done, options, runPreview]);

  // Reset transient state each time the dialog opens.
  useEffect(() => {
    if (!p.open) return;
    init.current = readOptions(p.current?.options, p.shelfName, p.topN);
    const i = init.current;
    setTitle(i.title);
    setShowQuestion(i.showQuestion);
    setScope(i.scope);
    setN(i.n);
    setIncludeNonPublic(i.includeNonPublic);
    setDone(null);
    setError(null);
    setNotice(null);
    setConfirm(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open]);

  const publish = async (replaceLink: boolean) => {
    const opts = options();
    if (!opts || !preview) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await post<{ url: string | null; publishedAt: string }>(`/api/shelves/${p.shelfId}/share`, { options: opts, digest: preview.digest, replaceLink, confirmed: true });
      setConfirm(null);
      setDone({ kind: r.url ? (p.current ? "replaced" : "published") : "updated", url: r.url });
      p.onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.code === "stale_preview") {
        setConfirm(null);
        setChecked(false);
        setNotice("Your pile changed since you last looked. We refreshed the preview below; check it again before publishing.");
        await runPreview(opts);
      } else setError(e instanceof Error ? e.message : "Could not publish.");
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await del(`/api/shelves/${p.shelfId}/share`);
      setConfirm(null);
      setDone({ kind: "stopped", url: null });
      p.onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not stop sharing.");
    } finally {
      setBusy(false);
    }
  };

  const omitted = preview ? describeOmitted(preview.omitted) : [];
  const canPublish = p.publishing && !!preview && !loading && checked && !busy && !!options();
  const published = !!p.current;

  return (
    <Dialog open={p.open} onClose={p.onClose} label={`Share ${p.shelfName}`} wide>
      <div className="share">
        {done ? (
          <Result done={done} title={title || p.shelfName} question={p.question} onClose={p.onClose} error={error} />
        ) : (
          <>
            <h2>Share pile</h2>
            <p className="muted share-lede">
              {published ? (
                <>
                  Published <b>{fmt(p.current!.publishedAt)}</b>. The page is a frozen copy; it doesn&apos;t change until you update it.
                </>
              ) : (
                "Anyone with the link can see this snapshot. It changes only when you update it."
              )}
            </p>

            {!p.publishing && (
              <div className="share-warn" role="alert">
                Sharing is unavailable until the site operator configures a copyright contact. You can still set things up here, but publishing is disabled.
              </div>
            )}

            <div className="share-grid">
              <div className="share-form">
                <label className="field">
                  <span>Title</span>
                  <input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
                </label>

                <fieldset className="share-fs">
                  <legend>What to show</legend>
                  <div className="seg share-seg" role="radiogroup" aria-label="Scope">
                    {(
                      [
                        ["ranking", "Whole ranking"],
                        ["top", "Top N"],
                        ["tiers", "Tier board"],
                      ] as [Scope, string][]
                    ).map(([k, label]) => (
                      <button key={k} type="button" role="radio" aria-checked={scope === k} onClick={() => setScope(k)}>
                        {label}
                      </button>
                    ))}
                  </div>
                  {scope === "top" && (
                    <label className="field share-n">
                      <span>How many {words.plural}</span>
                      <input className="input num" type="number" inputMode="numeric" min={1} max={500} value={Number.isFinite(n) ? n : ""} onChange={(e) => setN(e.target.valueAsNumber)} />
                    </label>
                  )}
                </fieldset>

                <Toggle checked={showQuestion} onChange={setShowQuestion} label="Show the question" hint={p.question ? `“${p.question}”` : "This pile has no question."} disabled={!p.question} />
                {words.isBook && <Toggle checked={includeNonPublic} onChange={setIncludeNonPublic} label="Include books that are private or followers-only on Hardcover" hint="Off by default. When off, books you haven't made public on Hardcover stay out of the page. Turn it on only if you're comfortable with them being visible to anyone with the link." />}
                {!words.isBook && <p className="muted share-fine">{noPrivate(words.unit)}</p>}
              </div>

              <div className="share-preview" aria-busy={loading}>
                <div className="share-preview-head">
                  <h3>Exact preview</h3>
                  <p className="share-status num" role="status">
                    {loading ? (
                      <>
                        <span className="share-spin" aria-hidden /> Updating preview…
                      </>
                    ) : preview ? (
                      `${preview.payload.entries.length} ${preview.payload.entries.length === 1 ? "entry" : "entries"} will be public.`
                    ) : null}
                  </p>
                </div>
                {preview ? (
                  <div className="pub-mini" data-stale={loading || undefined} role="region" aria-label="Preview of the public page, scrollable" tabIndex={0}>
                    <PublicBody shelf={preview.payload} poster={(id) => preview.previewArt?.[id] ?? null} />
                  </div>
                ) : (
                  <div className="share-empty">{error ? "Preview unavailable." : options() ? "Building preview…" : "Enter a title (up to 80 characters) to see a preview."}</div>
                )}
                <UnitCredit units={[p.unit]} />
                {preview && <p className="share-omit">{omitted.length ? <>Left out: {omitted.join(", ")}.</> : "Nothing is left out."}</p>}
              </div>
            </div>

            {notice && <p className="share-note" role="status">{notice}</p>}
            {error && <p className="share-error" role="alert">{error}</p>}

            <label className="share-check">
              <input type="checkbox" checked={checked} disabled={!preview || loading} onChange={(e) => setChecked(e.target.checked)} />
              <span>I&apos;ve checked the {words.plural} that will be visible</span>
            </label>

            {confirm === "replace" && (
              <div className="share-confirm" role="alertdialog" aria-label="Replace link">
                <p>
                  <b>Replace the link?</b> The current link stops working immediately for anyone who has it, and you get a new one.
                </p>
                <div className="dialog-actions">
                  <button className="btn" onClick={() => setConfirm(null)} disabled={busy}>
                    Cancel
                  </button>
                  <button className="btn brass" onClick={() => void publish(true)} disabled={!canPublish}>
                    Replace link
                  </button>
                </div>
              </div>
            )}
            {confirm === "stop" && (
              <div className="share-confirm" role="alertdialog" aria-label="Stop sharing">
                <p>
                  <b>Stop sharing?</b> The page disappears and the link stops working. You can publish again later, with a new link.
                </p>
                <div className="dialog-actions">
                  <button className="btn" onClick={() => setConfirm(null)} disabled={busy}>
                    Cancel
                  </button>
                  <button className="btn danger" onClick={() => void stop()} disabled={busy}>
                    Stop sharing
                  </button>
                </div>
              </div>
            )}

            {!confirm && (
              <div className="dialog-actions share-actions">
                {published && (
                  <button className="btn danger share-left" onClick={() => setConfirm("stop")} disabled={busy}>
                    Stop sharing
                  </button>
                )}
                <button className="btn quiet" onClick={p.onClose}>
                  Close
                </button>
                {published ? (
                  <>
                    <button className="btn" onClick={() => setConfirm("replace")} disabled={!canPublish}>
                      Replace link
                    </button>
                    <button className="btn brass" onClick={() => void publish(false)} disabled={!canPublish}>
                      {busy ? "Updating…" : "Update snapshot"}
                    </button>
                  </>
                ) : (
                  <button className="btn brass" onClick={() => void publish(false)} disabled={!canPublish}>
                    {busy ? "Publishing…" : "Publish"}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

export function Toggle(p: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className="share-toggle" data-disabled={p.disabled || undefined}>
      <input type="checkbox" role="switch" checked={p.checked} disabled={p.disabled} onChange={(e) => p.onChange(e.target.checked)} />
      <span className="share-track" aria-hidden />
      <span className="share-toggle-text">
        <b>{p.label}</b>
        {p.hint && <small>{p.hint}</small>}
      </span>
    </label>
  );
}

/** A link just made, and one button to pass it on: the system share sheet on a touch screen or in the app, a copy on a desktop. */
export function PublicLink({ url, title, text, note }: { url: string; title: string; text?: string; note: string }) {
  // What the button just did: the label to show for a moment.
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { coarse } = useInput();
  const system = coarse || platform() !== "web";
  const flash = (label: string) => {
    setCopied(label);
    setTimeout(() => setCopied(null), 2000);
  };
  const copy = async () => {
    if (system) {
      const r = await share({ title, text: text || undefined, url });
      if (r === "shared") flash("Shared");
      else if (r === "copied") flash("Copied");
      else if (r === "failed") setError("Couldn't share automatically. Select the link and copy it yourself.");
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      flash("Copied");
    } catch {
      setError("Couldn't copy automatically. Select the link and copy it yourself.");
    }
  };
  return (
    <>
      <div className="share-url">
        <input className="input" readOnly value={url} aria-label="Public link" onFocus={(e) => e.currentTarget.select()} />
        <button className="btn brass" onClick={() => void copy()}>
          {copied ? <Check size={16} /> : system ? <Share2 size={16} /> : <Copy size={16} />} {copied ?? (system ? "Share" : "Copy")}
        </button>
        <a className="btn" href={url} target="_blank" rel="noreferrer noopener">
          <ExternalLink size={16} /> Open
        </a>
      </div>
      <p className="muted share-fine">{note}</p>
      {error && <p className="share-error" role="alert">{error}</p>}
    </>
  );
}

function Result({ done, title, question, onClose, error }: { done: Done; title: string; question: string; onClose: () => void; error: string | null }) {
  const headline = { published: "It's live", replaced: "New link ready", updated: "Snapshot updated", stopped: "Sharing stopped" }[done.kind];
  return (
    <>
      <h2>{headline}</h2>
      {done.kind === "updated" && <p className="muted share-lede">Snapshot updated; your link is unchanged.</p>}
      {done.kind === "stopped" && <p className="muted share-lede">The public page is gone and the link no longer works.</p>}
      {done.kind === "replaced" && <p className="muted share-lede">The old link has stopped working. Send people the new one below.</p>}
      {done.url && <PublicLink url={done.url} title={title} text={question} note="Copy it now; for privacy we only keep a fingerprint. You can always replace the link." />}
      {error && <p className="share-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
    </>
  );
}
