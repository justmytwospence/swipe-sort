"use client";
// New pile from a file about something in particular (teams, restaurants, …).

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { ApiError, OfflineError, post } from "@/client/api";
import { buildRequest, requestProblem } from "@/client/import";
import { keptSelection, requestRow, type ImportAdapter } from "@/client/importAdapters";
import { keepImport, newSecret, rowKeys } from "@/client/importIdentity";
import { currentMe } from "@/client/library";
import { reloadShelves } from "@/client/shelves";
import { IMPORT_QUESTION } from "@/domain/import";
import { ImportSteps, useImportFlow } from "./ImportFlow";
import { boundedName } from "./pileName";
import { uuid } from "./uuid";

export function AdapterPile({ adapter, name, setName }: { adapter: ImportAdapter; name: string; setName: (v: string) => void }) {
  const router = useRouter();
  const ids = useId();
  const flow = useImportFlow(adapter);
  const [asked, setAsked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One id until it lands: a retry never makes a second pile.
  const [importId] = useState(uuid);

  const questions = flow.preview?.questions ?? [];
  const question = asked ?? questions[0] ?? IMPORT_QUESTION;
  const suggestion = boundedName(flow.preview?.name || (flow.docs.length === 1 ? flow.docs[0].name : ""), adapter.label);
  const base = buildRequest({ importId, name: name.trim() || suggestion, question, rows: flow.rows.map((r) => requestRow(r)) });
  const problem = flow.problem ?? requestProblem(base);

  const create = async () => {
    setSaving(true);
    setError(null);
    try {
      const account = currentMe()?.account.id;
      const identities = flow.rows.map((r) => r.identity);
      const secret = account && identities.every((x) => x != null) ? await newSecret() : null;
      const keys = secret ? await rowKeys(secret, identities as string[]) : null;
      const r = await post<{ id: string }>("/api/imports", {
        ...base,
        rows: keys ? base.rows.map((row, i) => ({ ...row, key: keys[i] })) : base.rows,
        adapter: adapter.id,
        ...(flow.preview?.historical ? { historical: true } : {}),
      });
      if (secret && account) await keepImport(account, importId, { secret, selection: keptSelection(flow.selection, flow.preview) });
      void reloadShelves();
      router.push(`/s/${r.id}`);
    } catch (e) {
      setError(e instanceof OfflineError ? "You appear to be offline. Try again when you're connected; it won't make a second pile." : e instanceof ApiError ? e.message : "That didn't save. Try again; it won't make a second pile.");
      setSaving(false);
    }
  };

  return (
    <>
      <ImportSteps flow={flow} />
      {flow.preview && (
        <>
          <section className="im-step" aria-labelledby={`${ids}-pile`}>
            <h2 id={`${ids}-pile`}>Pile</h2>
            <label className="field">
              <span>Name</span>
              <input className="input" aria-label="Pile name" maxLength={80} placeholder={suggestion} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {questions.length > 1 && (
              <div className="im-chips" role="group" aria-label="Suggested questions">
                {questions.map((q) => (
                  <button key={q} type="button" className="lb-chip" aria-pressed={question === q} data-on={question === q} onClick={() => setAsked(q)}>
                    {q}
                  </button>
                ))}
              </div>
            )}
            <label className="field">
              <span>Question</span>
              <input className="input" aria-label="Question" maxLength={160} value={question} onChange={(e) => setAsked(e.target.value)} />
            </label>
            <p className="im-privacy">The pile is private to your account. Only the names and subtitles above are sent, with {flow.rows.some((r) => r.imageUrl) && "their image links, "}{flow.rows.some((r) => r.details) && "any links and outlines (which only you see), "}{flow.rows.some((r) => r.imageUrl || r.details) && "and "}a code that lets this device recognize the same items in a newer file.</p>
          </section>
          <div className="im-actions">
            {(problem || error) && (
              <p className="ed-error" role="alert">
                {error ?? problem}
              </p>
            )}
            <button type="button" className="btn brass" disabled={saving || !!problem} onClick={() => void create()}>
              {saving ? "Creating…" : error ? "Try again" : "Create pile"}
            </button>
          </div>
        </>
      )}
    </>
  );
}
