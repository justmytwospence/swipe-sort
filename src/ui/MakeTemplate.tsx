"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, del, post } from "@/client/api";
import { labelProblems, TEMPLATE_MAX_ENTRIES, TEMPLATE_MAX_INSTRUCTIONS, TEMPLATE_MAX_TEXT, TEMPLATE_MIN_ENTRIES, type TemplateOptions } from "@/domain/pile-template";
import type { EntityKey, Unit } from "@/domain/types";
import type { TemplatePreview, TemplatePublished } from "@/server/pile-templates";
import { copyForUnit } from "./copy";
import { Dialog } from "./primitives";
import { PublicLink, Toggle } from "./Share";
import { TemplateIntro } from "./TemplateIntro";
import "./share.css";

type Item = TemplatePreview["items"][number];
type Done = TemplatePublished | "withdrawn";

/** Rows of fields a browser can show at once. A pile far over the limit has to be cut down as a pile first. */
const MAX_ROWS = 2 * TEMPLATE_MAX_ENTRIES;
const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** Publish a pile's items for others to rank themselves: what they will see, what to change first, and the link. */
export function MakeTemplateDialog(p: { open: boolean; onClose: () => void; shelfId: string; unit: Unit; publishing: boolean }) {
  const words = copyForUnit(p.unit);
  const [form, setForm] = useState<TemplateOptions | null>(null);
  const [preview, setPreview] = useState<TemplatePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const seq = useRef(0);
  /** The choices the preview on screen was made from. */
  const shown = useRef<TemplateOptions | null>(null);
  const url = `/api/shelves/${p.shelfId}/template`;

  const load = useCallback(
    async (options: TemplateOptions | null) => {
      const id = ++seq.current;
      let waiting = false;
      setLoading(true);
      try {
        const r = await post<TemplatePreview>(`${url}/preview`, { options });
        if (id !== seq.current) return;
        shown.current = options ?? r.options;
        if (!options) setForm(r.options);
        setPreview(r);
        setError(null);
      } catch (e) {
        if (id !== seq.current) return;
        // Renaming many items asks for many previews: wait out the limit instead of failing.
        waiting = e instanceof ApiError && e.status === 429;
        if (waiting) setTimeout(() => id === seq.current && void load(options), (Number((e as ApiError).body.retryAfter) || 5) * 1000);
        else setError(message(e, "Could not build the preview."));
      } finally {
        if (id === seq.current && !waiting) setLoading(false);
      }
    },
    [url],
  );

  useEffect(() => {
    if (!p.open) return;
    setForm(null);
    setPreview(null);
    setChecked(false);
    setError(null);
    setNotice(null);
    setConfirm(false);
    setDone(null);
    void load(null);
    return () => void seq.current++;
  }, [p.open, load]);

  const valid = !!form && !!form.title.trim() && form.question.trim().length >= 3;
  useEffect(() => {
    if (!form || form === shown.current) return;
    setChecked(false);
    if (!valid) return void seq.current++;
    const t = setTimeout(() => void load(form), 600);
    return () => clearTimeout(t);
  }, [form, valid, load]);

  const set = (change: Partial<TemplateOptions>) => setForm((f) => f && { ...f, ...change });
  const edit = useCallback((item: Item, field: "name" | "subtitle", value: string) => {
    setForm((f) => {
      if (!f) return f;
      const { [field]: _, ...rest } = f.edits[item.key] ?? {};
      const changed = value === item[field] ? rest : { ...rest, [field]: value };
      const { [item.key]: __, ...others } = f.edits;
      return { ...f, edits: Object.keys(changed).length ? { ...others, [item.key]: changed } : others };
    });
  }, []);
  const toggle = useCallback((key: EntityKey) => setForm((f) => f && { ...f, removed: f.removed.includes(key) ? f.removed.filter((k) => k !== key) : [...f.removed, key] }), []);

  const removed = useMemo(() => new Set(form?.removed), [form?.removed]);
  const kept = useMemo(() => (preview?.items ?? []).filter((i) => !removed.has(i.key)).map((i) => ({ ...i, ...form?.edits[i.key] })), [preview?.items, removed, form?.edits]);
  const problems = useMemo(() => labelProblems(kept), [kept]);
  const missing = [...problems.values()].filter((x) => x === "missing").length;
  const duplicates = problems.size - missing;
  const sizeProblem =
    kept.length < TEMPLATE_MIN_ENTRIES ? `A template needs at least ${TEMPLATE_MIN_ENTRIES} ${words.plural}.`
    : kept.length > TEMPLATE_MAX_ENTRIES ? `A template can have at most ${TEMPLATE_MAX_ENTRIES} ${words.plural}. This one has ${kept.length.toLocaleString()}: ${(preview?.items.length ?? 0) > MAX_ROWS ? "make a smaller pile first" : "remove some"}.`
    : null;
  const current = preview?.current;
  const ready = !!preview && form === shown.current && !loading;
  const canPublish = p.publishing && ready && valid && checked && !busy && !missing && !sizeProblem;

  const publish = async () => {
    if (!form || !preview) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setDone(await post<TemplatePublished>(url, { options: form, digest: preview.digest, confirmed: true }));
    } catch (e) {
      if (e instanceof ApiError && e.code === "stale_preview") {
        setChecked(false);
        setNotice("Your pile changed since you last looked. We refreshed the preview; check it again before publishing.");
        await load(form);
      } else setError(message(e, "Could not publish."));
    } finally {
      setBusy(false);
    }
  };
  const withdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await del(url);
      setDone("withdrawn");
    } catch (e) {
      setError(message(e, "Could not withdraw the template."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={p.open} onClose={p.onClose} label="Make template" wide>
      <div className="share">
        {done ? (
          <Result done={done} title={form?.title ?? ""} question={form?.question ?? ""} onClose={p.onClose} />
        ) : (
          <>
            <h2>Make template</h2>
            <p className="muted share-lede">
              {current
                ? `Version ${current.version} is live. A new version keeps the same link; anyone who already started keeps the version they have. We only keep a fingerprint of the link: if you lost it, withdraw this template and publish again for a new one.`
                : `Send people these ${words.plural} to rank for themselves. They never see your ranking, tiers or ratings, and you never see theirs.`}
            </p>
            {!p.publishing && (
              <div className="share-warn" role="alert">
                Templates are unavailable until the site operator configures a copyright contact. You can still set things up here, but publishing is disabled.
              </div>
            )}
            {form && preview ? (
              <>
                <div className="share-grid">
                  <div className="share-form">
                    <label className="field">
                      <span>Title</span>
                      <input className="input" value={form.title} maxLength={80} onChange={(e) => set({ title: e.target.value })} />
                    </label>
                    <label className="field">
                      <span>Question</span>
                      <input className="input" value={form.question} maxLength={160} onChange={(e) => set({ question: e.target.value })} />
                    </label>
                    <label className="field">
                      <span>Instructions (optional)</span>
                      <textarea className="input" rows={3} value={form.instructions} maxLength={TEMPLATE_MAX_INSTRUCTIONS} onChange={(e) => set({ instructions: e.target.value })} />
                    </label>
                    <Toggle
                      checked={form.showCreator && !!preview.creatorName}
                      disabled={!preview.creatorName}
                      onChange={(showCreator) => set({ showCreator })}
                      label="Show your name"
                      hint={preview.creatorName ? `“${preview.creatorName}”, your display name.` : "Add a display name in Account to use this."}
                    />
                    {words.isBook && <Toggle checked={form.includeNonPublic} onChange={(includeNonPublic) => set({ includeNonPublic })} label="Include books that are private or followers-only on Hardcover" hint={preview.omitted.nonPublic ? `${words.count(preview.omitted.nonPublic)} left out.` : undefined} />}
                  </div>
                  <div className="share-preview" aria-busy={loading}>
                    <div className="share-preview-head">
                      <h3>What people see first</h3>
                      <p className="share-status num" role="status">
                        {loading ? (
                          <>
                            <span className="share-spin" aria-hidden /> Updating preview…
                          </>
                        ) : (
                          `${words.count(preview.template.entries.length)} will be public.`
                        )}
                      </p>
                    </div>
                    <div className="pub-mini" data-stale={loading || undefined} role="region" aria-label="Preview of the template page, scrollable" tabIndex={0}>
                      <TemplateIntro template={preview.template} poster={(id) => preview.art[id] ?? null} />
                    </div>
                  </div>
                </div>

                <section className="tpl-items" aria-label={`${words.Many} in the template`}>
                  <h3>{words.Many}</h3>
                  <p className="muted share-fine">
                    Changes here are only for the template. Everyone gets the {words.plural} in their own order.
                    {preview.omitted.excluded > 0 && ` ${words.count(preview.omitted.excluded)} you excluded from the pile ${preview.omitted.excluded === 1 ? "is" : "are"} left out.`}
                    {p.unit === "item" && " Images from your file stay private."}
                  </p>
                  {problems.size > 0 && (
                    <p className="share-fine tpl-flags" role="status">
                      {[missing && `${missing} without a name`, duplicates && `${duplicates} that look the same`].filter(Boolean).join(", ")}
                    </p>
                  )}
                  {preview.items.length <= MAX_ROWS && (
                    <ul className="tpl-list">
                      {preview.items.map((i) => (
                        <Row key={i.key} item={i} name={form.edits[i.key]?.name} subtitle={form.edits[i.key]?.subtitle} removed={removed.has(i.key)} problem={problems.get(i.key)} onEdit={edit} onToggle={toggle} />
                      ))}
                    </ul>
                  )}
                  {sizeProblem && <p className="share-error">{sizeProblem}</p>}
                </section>

                <p className="share-note">
                  The list itself can be personal: even without your ranking it may say what you have {words.finished} or care about. Anyone with the link can see all of it, and people who save it keep their copy.
                </p>
                {notice && <p className="share-note" role="status">{notice}</p>}
                <label className="share-check">
                  <input type="checkbox" checked={checked} disabled={!ready} onChange={(e) => setChecked(e.target.checked)} />
                  <span>I&apos;ve checked the {words.plural} that will be visible</span>
                </label>
              </>
            ) : (
              <div className="share-empty">{error ? "Preview unavailable." : "Building preview…"}</div>
            )}
            {error && <p className="share-error" role="alert">{error}</p>}

            {confirm ? (
              <div className="share-confirm" role="alertdialog" aria-label="Withdraw template">
                <p>
                  <b>Withdraw this template?</b> The link stops working for good, also for people who are part way through. Piles they already saved stay theirs. Publishing again makes a new link.
                </p>
                <div className="dialog-actions">
                  <button className="btn" onClick={() => setConfirm(false)} disabled={busy}>
                    Cancel
                  </button>
                  <button className="btn danger" onClick={() => void withdraw()} disabled={busy}>
                    Withdraw
                  </button>
                </div>
              </div>
            ) : (
              <div className="dialog-actions share-actions">
                {current && (
                  <button className="btn danger share-left" onClick={() => setConfirm(true)} disabled={busy}>
                    Withdraw…
                  </button>
                )}
                <button className="btn quiet" onClick={p.onClose}>
                  Close
                </button>
                <button className="btn brass" onClick={() => void publish()} disabled={!canPublish}>
                  {busy ? "Publishing…" : current ? "Publish new version" : "Publish"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

const Row = memo(function Row(p: { item: Item; name?: string; subtitle?: string; removed: boolean; problem?: "missing" | "duplicate"; onEdit: (item: Item, field: "name" | "subtitle", value: string) => void; onToggle: (key: EntityKey) => void }) {
  const { item } = p;
  const label = item.name || "this item";
  return (
    <li data-removed={p.removed || undefined}>
      <input className="input" value={p.name ?? item.name} maxLength={TEMPLATE_MAX_TEXT} disabled={p.removed} aria-label={`Name of ${label}`} aria-invalid={p.problem === "missing" || undefined} onChange={(e) => p.onEdit(item, "name", e.target.value)} />
      <input className="input" value={p.subtitle ?? item.subtitle} maxLength={TEMPLATE_MAX_TEXT} disabled={p.removed} aria-label={`Second line of ${label}`} onChange={(e) => p.onEdit(item, "subtitle", e.target.value)} />
      <button type="button" className="btn small" onClick={() => p.onToggle(item.key)} aria-label={`${p.removed ? "Put back" : "Remove"} ${label}`}>
        {p.removed ? "Put back" : "Remove"}
      </button>
      {p.problem && <small>{p.problem === "missing" ? "Needs a name." : "Looks the same as another one."}</small>}
    </li>
  );
});

function Result({ done, title, question, onClose }: { done: Done; title: string; question: string; onClose: () => void }) {
  return (
    <>
      <h2>{done === "withdrawn" ? "Template withdrawn" : done.url ? "It's live" : `Version ${done.version} is live`}</h2>
      {done === "withdrawn" ? (
        <p className="muted share-lede">The link no longer works. Piles people already saved are theirs and stay.</p>
      ) : done.url ? (
        <PublicLink url={done.url} title={title} text={question} note="Copy it now; for privacy we only keep a fingerprint. To get a new link, withdraw the template and publish it again." />
      ) : (
        <p className="muted share-lede">Your link is unchanged. Anyone who already started keeps the version they have.</p>
      )}
      <div className="dialog-actions">
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
    </>
  );
}
