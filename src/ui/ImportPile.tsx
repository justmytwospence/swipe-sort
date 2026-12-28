"use client";
// Import file: choose a CSV, TSV or .xlsx file, map its columns, preview, and create a private pile.
// Only the mapped cells of valid rows are sent; images are not loaded until the pile exists.

import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { ApiError, OfflineError, post } from "@/client/api";
import { buildRequest, buildRows, columnLabels, detectMapping, fileStem, ImportFileError, looksLikeHeader, readImportFile, requestProblem, type Mapping, type Sheet } from "@/client/import";
import { listAdapter } from "@/client/adapters/list";
import { ADAPTERS, emptySelection } from "@/client/importAdapters";
import { keepImport, newSecret, rowKeys } from "@/client/importIdentity";
import { currentMe } from "@/client/library";
import { reloadShelves } from "@/client/shelves";
import { AdapterPile } from "./AdapterPile";
import { boundedName } from "./pileName";
import { uuid } from "./uuid";
import { IMPORT_MAX_COLUMNS, IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ROWS, IMPORT_QUESTION } from "@/domain/import";
import "./editor.css";
import "./library.css";
import "./import.css";

const ACCEPT = ".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PREVIEW = 5;
const SHOWN_ERRORS = 20;

type Loaded = { sheet: Sheet; fileName: string; importId: string };

type NameOverride = { value: string; onChange: (value: string) => void };

/** What the file holds: any list, or something SwipeSort knows how to read. */
export function ImportPile({ nameOverride }: { nameOverride?: NameOverride }) {
  const [kind, setKind] = useState<string | null>(null);
  const [localName, setLocalName] = useState("");
  const name = nameOverride?.value ?? localName;
  const setName = nameOverride?.onChange ?? setLocalName;
  const adapter = ADAPTERS.find((a) => a.id === kind);
  return (
    <div className="im">
      <div className="im-chips" role="group" aria-label="What's in the file">
        {[{ id: null, label: "Any list" }, ...ADAPTERS].map((a) => (
          <button key={a.id ?? "list"} type="button" className="lb-chip" aria-pressed={kind === a.id} data-on={kind === a.id} onClick={() => setKind(a.id)}>
            {a.label}
          </button>
        ))}
      </div>
      {adapter ? <AdapterPile key={adapter.id} adapter={adapter} name={name} setName={setName} /> : <ListPile name={name} setName={setName} />}
    </div>
  );
}

function ListPile({ name, setName }: { name: string; setName: (v: string) => void }) {
  const router = useRouter();
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [header, setHeader] = useState(true);
  const [mapping, setMapping] = useState<Mapping>({ name: null, subtitle: null, image: null });
  /** A column that identifies each row, so a newer file can update the pile. */
  const [idColumn, setIdColumn] = useState<number | null>(null);
  const [question, setQuestion] = useState(IMPORT_QUESTION);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    setFileError(null);
    setSaveError(null);
    try {
      const sheet = await readImportFile(file);
      const h = looksLikeHeader(sheet.rows[0] ?? []);
      // A new file is a new import: retries of this one reuse its id, so the server never makes two piles.
      setLoaded({ sheet, fileName: file.name, importId: uuid() });
      setHeader(h);
      setMapping(detectMapping(sheet, h));
      setIdColumn(h ? listAdapter.detect(sheet.rows[0] ?? []).id : null);
      setQuestion(IMPORT_QUESTION);
    } catch (e) {
      setLoaded(null);
      setFileError(e instanceof ImportFileError ? e.message : "This file couldn't be read. Choose a .csv, .tsv or .xlsx file.");
    } finally {
      setReading(false);
      if (input.current) input.current.value = "";
    }
  };

  const setHeaderRow = (h: boolean) => {
    if (!loaded) return;
    setHeader(h);
    setMapping(detectMapping(loaded.sheet, h));
    setIdColumn(h ? listAdapter.detect(loaded.sheet.rows[0] ?? []).id : null);
  };

  const labels = useMemo(() => (loaded ? columnLabels(loaded.sheet, header) : []), [loaded, header]);
  const built = useMemo(() => (loaded ? buildRows(loaded.sheet, header, mapping) : null), [loaded, header, mapping]);
  const suggestion = boundedName(loaded ? fileStem(loaded.fileName) : "", "Imported List");
  const request = useMemo(() => (loaded && built ? buildRequest({ importId: loaded.importId, name: name.trim() || suggestion, question, rows: built.rows }) : null), [loaded, built, name, suggestion, question]);
  const listed = useMemo(() => (loaded && idColumn != null ? listAdapter.parse([{ name: "", sheet: loaded.sheet, header, mapping: { ...mapping, id: idColumn } }], emptySelection()) : null), [loaded, header, mapping, idColumn]);
  const problem = request ? listed?.errors[0] ?? requestProblem(request) : null;

  const create = async () => {
    if (!request || problem) return;
    setSaving(true);
    setSaveError(null);
    try {
      const account = currentMe()?.account.id;
      const secret = listed && account ? await newSecret() : null;
      const keys = secret ? await rowKeys(secret, listed!.rows.map((r) => r.identity!)) : null;
      const r = await post<{ id: string }>("/api/imports", keys ? { ...request, adapter: listAdapter.id, rows: request.rows.map((row, i) => ({ ...row, key: keys[i] })) } : request);
      if (secret && account) await keepImport(account, request.importId, { secret, selection: emptySelection() });
      void reloadShelves();
      router.push(`/s/${r.id}`);
    } catch (e) {
      setSaveError(e instanceof OfflineError ? "You appear to be offline. Try again when you're connected; it won't make a second pile." : e instanceof ApiError ? e.message : "That didn't save. Try again; it won't make a second pile.");
      setSaving(false);
    }
  };

  const columnSelect = (key: keyof Mapping, label: string, optional: boolean) => (
    <label className="im-map-field">
      <span>
        {label}
        {optional ? <em> optional</em> : null}
      </span>
      <select
        className="select"
        aria-label={`${label} column`}
        value={mapping[key] == null ? "" : String(mapping[key])}
        onChange={(e) => setMapping((m) => ({ ...m, [key]: e.target.value === "" ? null : Number(e.target.value) }))}
      >
        {optional ? <option value="">None</option> : mapping[key] == null ? <option value="">Choose a column</option> : null}
        {labels.map((l, i) => (
          <option key={i} value={i}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <section className="im-step" aria-labelledby={`${ids}-file`}>
        <h2 id={`${ids}-file`}>File</h2>
        <p className="ed-hint">
          A .csv, .tsv or .xlsx file (the first sheet), up to {Math.round(IMPORT_MAX_FILE_BYTES / (1024 * 1024))} MB, {IMPORT_MAX_COLUMNS} columns and {IMPORT_MAX_ROWS.toLocaleString()} rows. Each row becomes one item to rank; only a name is required. Old .xls files: save them as .xlsx first.
        </p>
        <div className="im-file">
          <input ref={input} id={`${ids}-input`} className="sr-only" type="file" accept={ACCEPT} aria-label="Choose a file to import" onChange={(e) => void choose(e.target.files?.[0])} />
          <button type="button" className="btn" disabled={reading} onClick={() => input.current?.click()}>
            <FileUp size={16} /> {reading ? "Reading…" : loaded ? "Choose another file" : "Choose a file"}
          </button>
          {loaded && <span className="im-file-name">{loaded.fileName}</span>}
        </div>
        {fileError && (
          <p className="ed-error" role="alert">
            {fileError}
          </p>
        )}
      </section>

      {loaded && built && (
        <>
          <section className="im-step" aria-labelledby={`${ids}-map`}>
            <h2 id={`${ids}-map`}>Columns</h2>
            <label className="im-check">
              <input type="checkbox" checked={header} onChange={(e) => setHeaderRow(e.target.checked)} />
              First row is a header
            </label>
            <div className="im-map">
              {columnSelect("name", "Name", false)}
              {columnSelect("subtitle", "Subtitle", true)}
              {columnSelect("image", "Image URL", true)}
              <label className="im-map-field">
                <span>
                  ID<em> optional</em>
                </span>
                <select className="select" aria-label="ID column" value={idColumn ?? ""} onChange={(e) => setIdColumn(e.target.value === "" ? null : Number(e.target.value))}>
                  <option value="">None</option>
                  {labels.map((l, i) => (
                    <option key={i} value={i}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="ed-hint">An ID column, one per row and never reused, lets a newer file update this pile by itself. The IDs stay on this device.</p>
            <p className="ed-hint">Only the name, subtitle and image columns are sent to SwipeSort. Everything else in the file stays on this device.</p>
          </section>

          <section className="im-step" aria-labelledby={`${ids}-preview`}>
            <h2 id={`${ids}-preview`}>Preview</h2>
            <p className="im-total" aria-live="polite">
              <b className="num">{built.rows.length.toLocaleString()}</b> {built.rows.length === 1 ? "item" : "items"}
              {built.errors.length > 0 && (
                <span className="faint">
                  {" "}
                  · {built.errors.length.toLocaleString()} {built.errors.length === 1 ? "row is" : "rows are"} left out
                </span>
              )}
            </p>
            {built.rows.length > 0 ? (
              <table className="im-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    {mapping.subtitle != null && <th scope="col">Subtitle</th>}
                    {mapping.image != null && <th scope="col">Image URL</th>}
                  </tr>
                </thead>
                <tbody>
                  {built.rows.slice(0, PREVIEW).map((r, i) => (
                    <tr key={i}>
                      <td className="serif">{r.name}</td>
                      {mapping.subtitle != null && <td>{r.subtitle ?? ""}</td>}
                      {mapping.image != null && <td className="im-url">{r.imageUrl ?? ""}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">No rows can be imported with this mapping yet.</p>
            )}
            {built.errors.length > 0 && (
              <div className="im-errors" role="group" aria-label="Rows left out">
                <ul>
                  {built.errors.slice(0, SHOWN_ERRORS).map((e) => (
                    <li key={e.line}>
                      <span className="num">Row {e.line}</span> {e.message}
                    </li>
                  ))}
                </ul>
                {built.errors.length > SHOWN_ERRORS && <p className="faint">and {built.errors.length - SHOWN_ERRORS} more</p>}
              </div>
            )}
          </section>

          <section className="im-step" aria-labelledby={`${ids}-pile`}>
            <h2 id={`${ids}-pile`}>Pile</h2>
            <label className="field">
              <span>Name</span>
              <input className="input" aria-label="Pile name" maxLength={80} placeholder={suggestion} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>Question</span>
              <input className="input" aria-label="Question" maxLength={160} value={question} onChange={(e) => setQuestion(e.target.value)} />
            </label>
            <p className="im-privacy">
              The pile is private to your account. {mapping.image != null ? "Images load from the sites in your image URLs whenever the pile is shown, which lets those sites see your IP address; SwipeSort doesn't copy them. Broken or blocked images show the title instead." : "Without an image column, each item shows its title as a cover."}
            </p>
          </section>

          <div className="im-actions">
            {(problem || saveError) && (
              <p className="ed-error" role="alert">
                {saveError ?? problem}
              </p>
            )}
            <button type="button" className="btn brass" disabled={saving || !!problem} onClick={() => void create()}>
              {saving ? "Creating…" : saveError ? "Try again" : "Create pile"}
            </button>
          </div>
        </>
      )}
    </>
  );
}
