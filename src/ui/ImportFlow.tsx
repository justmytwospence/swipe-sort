"use client";
// Reading files with one of the adapters (client/importAdapters.ts), down to the rows to rank: the
// steps New pile and Update from file share. Everything here stays in the browser.

import { Download, FileUp, X } from "lucide-react";
import { useDeferredValue, useId, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ImportFileError } from "@/client/import";
import { documentColumns, emptySelection, filterValues, isMapped, mappingFor, readAmount, readDocument, selectRows, type AdapterPreview, type EditableDef, type FilterDef, type ImportAdapter, type ImportDocument, type PreviewRow, type Range, type Selection } from "@/client/importAdapters";
import { IMPORT_MAX_ROWS, IMPORT_MAX_TEXT, IMPORT_MIN_ROWS } from "@/domain/import";
import { OUTLINE_SIZE, outlinePath } from "@/domain/itemDetails";
import "./editor.css";
import "./library.css";
import "./import.css";

const PAGE = 25;
const SHOWN = 20;
/** Values a filter lists before "Show all". */
const VALUES = 12;

export type ImportFlow = {
  adapter: ImportAdapter;
  docs: ImportDocument[];
  setDocs: Dispatch<SetStateAction<ImportDocument[]>>;
  selection: Selection;
  setSelection: (change: (s: Selection) => Selection) => void;
  preview: AdapterPreview | null;
  /** What would be imported: filtered, edited, without the rows you left out. */
  rows: PreviewRow[];
  shown: { row: PreviewRow; left: boolean }[];
  /** Why it can't be imported yet. */
  problem: string | null;
};

export function useImportFlow(adapter: ImportAdapter, initial?: Selection): ImportFlow {
  const [docs, setDocs] = useState<ImportDocument[]>([]);
  const [selection, setSelection] = useState<Selection>(initial ?? emptySelection);
  const mapped = docs.length > 0 && docs.every((d) => isMapped(adapter, d));
  // Reading again is needed only for what the reader looks at, not for each filter or edit.
  const { choices, merges, values } = selection;
  const read = useMemo(() => (mapped ? adapter.parse(docs, { ...emptySelection(), choices, merges, values }) : null), [mapped, adapter, docs, choices, merges, values]);
  const shown = useMemo(() => (read ? selectRows(read, selection) : []), [read, selection]);
  const rows = useMemo(() => shown.filter((r) => !r.left).map((r) => r.row), [shown]);
  const problem = !docs.length
    ? "Choose a file."
    : !read
      ? `Choose the column for ${adapter.fields.filter((f) => f.required && docs.some((d) => d.sheet && d.mapping[f.key] == null)).map((f) => f.label.toLowerCase()).join(" and ")}.`
      : read.errors[0] ?? (rows.length < IMPORT_MIN_ROWS ? `A pile needs at least ${IMPORT_MIN_ROWS} items.` : rows.length > IMPORT_MAX_ROWS ? `A pile can hold at most ${IMPORT_MAX_ROWS.toLocaleString()} items. Filter the list first.` : null);
  return { adapter, docs, setDocs, selection, setSelection, preview: read, rows, shown, problem };
}

export function ImportSteps({ flow }: { flow: ImportFlow }) {
  const { adapter, docs, preview, selection, setSelection } = flow;
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (files: FileList | null) => {
    if (!files?.length) return;
    setReading(true);
    setError(null);
    const read: ImportDocument[] = [];
    const failed: string[] = [];
    for (const f of [...files]) {
      try {
        read.push(await readDocument(adapter, f));
      } catch (e) {
        failed.push(`${f.name}: ${e instanceof ImportFileError ? e.message : "This file couldn't be read."}`);
      }
    }
    if (read.length) flow.setDocs((now) => (adapter.multiple ? [...now, ...read] : [read[0]]));
    setError(failed.length ? failed.slice(0, 5).join(" ") : null);
    setReading(false);
    if (input.current) input.current.value = "";
  };
  const setDoc = (i: number, d: ImportDocument) => flow.setDocs(docs.map((x, j) => (j === i ? d : x)));

  return (
    <>
      <section className="im-step" aria-labelledby={`${ids}-file`}>
        <h2 id={`${ids}-file`}>{adapter.multiple ? "Files" : "File"}</h2>
        <p className="ed-hint">{adapter.hint}</p>
        <div className="im-file">
          <input ref={input} className="sr-only" type="file" accept={adapter.accept} multiple={adapter.multiple} aria-label={adapter.multiple ? "Choose files to import" : "Choose a file to import"} onChange={(e) => void choose(e.target.files)} />
          <button type="button" className="btn" disabled={reading} onClick={() => input.current?.click()}>
            <FileUp size={16} /> {reading ? "Reading…" : !docs.length ? (adapter.multiple ? "Choose files" : "Choose a file") : adapter.multiple ? "Add files" : "Choose another file"}
          </button>
          {adapter.builtins?.map((b) => (
            <button key={b.id} type="button" className="btn" aria-pressed={docs[0]?.data === b.data} onClick={() => (setError(null), flow.setDocs([{ name: b.label, sheet: null, header: false, mapping: {}, data: b.data }]))}>
              {b.label}
            </button>
          ))}
        </div>
        {docs.length > 0 && (
          <ul className="im-docs">
            {docs.map((d, i) => (
              <li key={i}>
                <Columns adapter={adapter} doc={d} onChange={(next) => setDoc(i, next)} />
                <button type="button" className="btn quiet icon" aria-label={`Remove ${d.name}`} onClick={() => flow.setDocs(docs.filter((_, j) => j !== i))}>
                  <X size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="ed-error" role="alert">
            {error}
          </p>
        )}
      </section>
      {adapter.remote && <Remote remote={adapter.remote} docs={docs} onRead={(d) => flow.setDocs((now) => (now.some((x) => x.source === d.source) ? now.map((x) => (x.source === d.source ? d : x)) : [...now, d]))} />}

      {preview && (
        <>
          {preview.choices.map((c) => (
            <section key={c.key} className="im-step">
              <h2>{c.label}</h2>
              <div className="ed-choices" role="radiogroup" aria-label={c.label}>
                {c.options.map((o) => (
                  <label key={o.value} className="ed-choice" data-on={c.value === o.value}>
                    <input type="radio" name={`${ids}-${c.key}`} checked={c.value === o.value} onChange={() => setSelection((s) => ({ ...s, choices: { ...s.choices, [c.key]: o.value } }))} />
                    <b>{o.label}</b>
                  </label>
                ))}
              </div>
            </section>
          ))}
          {preview.suggestions.length > 0 && <Suggestions flow={flow} preview={preview} />}
          <Filters preview={preview} selection={selection} setSelection={setSelection} />
          <Rows flow={flow} preview={preview} />
        </>
      )}
    </>
  );
}

function Columns({ adapter, doc, onChange }: { adapter: ImportAdapter; doc: ImportDocument; onChange: (d: ImportDocument) => void }) {
  const [open, setOpen] = useState(() => !isMapped(adapter, doc));
  if (!doc.sheet) return <span className="im-file-name">{doc.name}</span>;
  const sheet = doc.sheet;
  const labels = documentColumns(doc);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="im-file-name">{doc.name}</span> <span className="faint">Columns</span>
      </summary>
      <label className="im-check">
        <input type="checkbox" checked={doc.header} onChange={(e) => onChange({ ...doc, header: e.target.checked, mapping: mappingFor(adapter, sheet, e.target.checked) })} />
        First row is a header
      </label>
      <div className="im-map">
        {adapter.fields.map((f) => (
          <label key={f.key} className="im-map-field">
            <span>
              {f.label}
              {!f.required && <em> optional</em>}
            </span>
            <select className="select" aria-label={`${f.label} column in ${doc.name}`} value={doc.mapping[f.key] ?? ""} onChange={(e) => onChange({ ...doc, mapping: { ...doc.mapping, [f.key]: e.target.value === "" ? null : Number(e.target.value) } })}>
              <option value="">{f.required ? "Choose a column" : "None"}</option>
              {labels.map((l, i) => (
                <option key={i} value={i}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

/** The address you type, among the ones being read or that failed. */
const TYPED = "";

/** Reads things from the web, each only when you ask for it and whatever happens to the others. */
function Remote({ remote, docs, onRead }: { remote: NonNullable<ImportAdapter["remote"]>; docs: ImportDocument[]; onRead: (d: ImportDocument & { source: string }) => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [all, setAll] = useState(false);
  const list = useMemo(() => remote.list(docs), [remote, docs]);
  const summary = remote.summary(docs, list.filter((f) => errors[f.url]).length);
  const read = async (row: string, address: string) => {
    setBusy((b) => [...b, row]);
    setErrors((e) => ({ ...e, [row]: undefined }));
    try {
      const d = await remote.read(address);
      onRead(d);
      if (row === TYPED) setUrl("");
      setErrors((e) => ({ ...e, [d.source]: undefined }));
    } catch (e) {
      setErrors((x) => ({ ...x, [row]: e instanceof ImportFileError ? e.message : "That feed couldn't be read. Try again." }));
    } finally {
      setBusy((b) => b.filter((x) => x !== row));
    }
  };
  return (
    <section className="im-step" aria-label="From the web">
      <h2>From the web</h2>
      <p className="ed-hint">For a public feed, SwipeSort&apos;s server can read its latest items for you. It sees that one address and keeps nothing.</p>
      <form
        className="im-file"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim() && !busy.includes(TYPED)) void read(TYPED, url.trim());
        }}
      >
        <input className="input" type="url" inputMode="url" aria-label="Feed address" placeholder="https://example.com/feed.xml" value={url} readOnly={busy.includes(TYPED)} onChange={(e) => setUrl(e.target.value)} />
        <button className="btn" disabled={!url.trim() || busy.includes(TYPED)}>
          <Download size={16} /> {busy.includes(TYPED) ? "Reading…" : remote.label}
        </button>
      </form>
      {errors[TYPED] && (
        <p className="ed-error" role="alert">
          {errors[TYPED]}
        </p>
      )}
      {summary && (
        <p className="ed-hint" role="status">
          {summary}
        </p>
      )}
      {list.length > 0 && (
        <ul className="im-list">
          {(all ? list : list.slice(0, 8)).map((f) => (
            <li key={f.url} className="im-remote">
              <span>
                {f.label} {f.items != null && <span className="faint num">{f.items === 1 ? "1 item" : `${f.items.toLocaleString()} items`}</span>}
              </span>
              <button type="button" className="btn small" disabled={busy.includes(f.url)} aria-label={errors[f.url] ? `Retry ${f.label}` : f.items != null ? `Refresh ${f.label}` : `${remote.label} of ${f.label}`} onClick={() => void read(f.url, f.url)}>
                {busy.includes(f.url) ? "Reading…" : errors[f.url] ? "Retry" : f.items != null ? "Refresh" : remote.label}
              </button>
              {errors[f.url] && (
                <p className="ed-error" role="alert">
                  {errors[f.url]}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {!all && list.length > 8 && (
        <button type="button" className="lb-link" onClick={() => setAll(true)}>
          Show all {list.length.toLocaleString()}
        </button>
      )}
    </section>
  );
}

function Suggestions({ flow, preview }: { flow: ImportFlow; preview: AdapterPreview }) {
  const [all, setAll] = useState(false);
  const { merges } = flow.selection;
  const toggle = (id: string) => flow.setSelection((s) => ({ ...s, merges: s.merges.includes(id) ? s.merges.filter((x) => x !== id) : [...s.merges, id] }));
  return (
    <section className="im-step" aria-label="Possible duplicates">
      <h2>Possible duplicates</h2>
      <p className="ed-hint">These look alike but might not be the same. Tick the ones to rank as one item; the rest stay apart.</p>
      <ul className="im-list">
        {(all ? preview.suggestions : preview.suggestions.slice(0, SHOWN)).map((s) => (
          <li key={s.id}>
            <label className="im-check">
              <input type="checkbox" checked={merges.includes(s.id)} onChange={() => toggle(s.id)} />
              <span>
                {s.label} <span className="faint">{s.detail}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {!all && preview.suggestions.length > SHOWN && (
        <button type="button" className="lb-link" onClick={() => setAll(true)}>
          Show all {preview.suggestions.length.toLocaleString()}
        </button>
      )}
    </section>
  );
}

function Filters({ preview, selection, setSelection }: { preview: AdapterPreview; selection: Selection; setSelection: ImportFlow["setSelection"] }) {
  // A filter that can't tell rows apart is only noise.
  const useful = preview.filters.map((def) => ({ def, values: filterValues(preview.rows, def.facet) })).filter(({ def, values }) => (def.kind === "choice" ? values.length > 1 : values.some((v) => v.value !== "")) || selection.filters[def.facet]);
  if (!useful.length) return null;
  const set = (facet: string, value: string[] | Range) => setSelection((s) => ({ ...s, filters: { ...s.filters, [facet]: value } }));
  return (
    <section className="im-step" aria-label="Filters">
      <h2>Which ones</h2>
      <div className="im-filters">
        {useful.map(({ def, values }) => (def.kind === "choice" ? <ChoiceFilter key={def.facet} def={def} values={values} chosen={(selection.filters[def.facet] as string[] | undefined) ?? []} onChange={(v) => set(def.facet, v)} /> : <RangeFilter key={def.facet} def={def} range={(selection.filters[def.facet] as Range | undefined) ?? {}} onChange={(v) => set(def.facet, v)} />))}
      </div>
      <p className="ed-hint">What you filter by stays on this device.</p>
    </section>
  );
}

function ChoiceFilter({ def, values, chosen, onChange }: { def: FilterDef; values: { value: string; count: number }[]; chosen: string[]; onChange: (v: string[]) => void }) {
  const [all, setAll] = useState(false);
  const list = all ? values : values.slice(0, VALUES);
  return (
    <fieldset className="im-filter">
      <legend>{def.label}</legend>
      <div className="im-chips">
        {list.map(({ value, count }) => (
          <button key={value} type="button" className="lb-chip" aria-pressed={chosen.includes(value)} data-on={chosen.includes(value)} onClick={() => onChange(chosen.includes(value) ? chosen.filter((x) => x !== value) : [...chosen, value])}>
            {def.labels?.[value] ?? (value || "Not given")} <b className="num">{count.toLocaleString()}</b>
          </button>
        ))}
        {!all && values.length > VALUES && (
          <button type="button" className="lb-link" onClick={() => setAll(true)}>
            {values.length - VALUES} more
          </button>
        )}
      </div>
    </fieldset>
  );
}

function RangeFilter({ def, range, onChange }: { def: FilterDef; range: Range; onChange: (r: Range) => void }) {
  const type = def.kind === "date" ? "date" : "number";
  const field = (end: "min" | "max", label: string) => <input className="input" type={type} step={type === "number" ? "any" : undefined} aria-label={`${def.label} ${label}`} value={range[end] ?? ""} onChange={(e) => onChange({ ...range, [end]: e.target.value || undefined })} />;
  return (
    <fieldset className="im-filter">
      <legend>{def.label}</legend>
      <div className="im-range">
        {field("min", "from")} <span aria-hidden>to</span> {field("max", "to")}
      </div>
    </fieldset>
  );
}

function Rows({ flow, preview }: { flow: ImportFlow; preview: AdapterPreview }) {
  const [page, setPage] = useState(0);
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim().toLowerCase());
  const { shown, rows, setSelection } = flow;
  // The ones to look at come first, in the order they were read.
  const list = useMemo(() => {
    const found = dq ? shown.filter(({ row }) => `${row.name} ${row.subtitle ?? ""}`.toLowerCase().includes(dq)) : shown;
    return [...found.filter((r) => r.row.flag), ...found.filter((r) => !r.row.flag)];
  }, [shown, dq]);
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const at = Math.min(page, pages - 1);
  const edit = (identity: string, change: { name?: string; subtitle?: string }) => setSelection((s) => ({ ...s, edits: { ...s.edits, [identity]: { ...s.edits[identity], ...change } } }));
  const correct = (identity: string, change: Record<string, number | null> | null) =>
    setSelection((s) => {
      const { [identity]: before, ...values } = s.values ?? {};
      return { ...s, values: change ? { ...values, [identity]: { ...before, ...change } } : values };
    });
  const leave = (identity: string) => setSelection((s) => ({ ...s, left: s.left.includes(identity) ? s.left.filter((x) => x !== identity) : [...s.left, identity] }));
  return (
    <section className="im-step" aria-label="Preview">
      <h2>Preview</h2>
      <p className="im-total" aria-live="polite">
        <b className="num">{rows.length.toLocaleString()}</b> {rows.length === 1 ? "item" : "items"} <span className="faint">· {preview.summary}</span>
      </p>
      {preview.notes.length > 0 && (
        <details className="im-notes">
          <summary>
            {preview.notes.length.toLocaleString()} {preview.notes.length === 1 ? "note" : "notes"}
          </summary>
          <ul>
            {preview.notes.slice(0, SHOWN).map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
          {preview.notes.length > SHOWN && <p className="faint">and {(preview.notes.length - SHOWN).toLocaleString()} more</p>}
        </details>
      )}
      {preview.errors.length > 0 && (
        <div className="im-errors" role="alert">
          <ul>
            {preview.errors.slice(0, SHOWN).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {shown.length > PAGE && <input className="input" type="search" aria-label="Find in the preview" placeholder="Find" value={q} onChange={(e) => (setQ(e.target.value), setPage(0))} />}
      <ul className="im-rows">
        {list.slice(at * PAGE, (at + 1) * PAGE).map(({ row, left }, i) => (
          <li key={row.identity ?? `${at}-${i}`} data-left={left || undefined}>
            {row.identity != null ? (
              <>
                <input type="checkbox" checked={!left} aria-label={`Include ${row.name}`} onChange={() => leave(row.identity!)} />
                <Shaped lines={row.details?.outline}>
                  <EditCell key={`n:${row.name}`} label={`Name of ${row.name}`} value={row.name} required onSave={(name) => edit(row.identity!, { name })} />
                </Shaped>
                <EditCell key={`s:${row.subtitle}`} label={`Subtitle of ${row.name}`} value={row.subtitle ?? ""} onSave={(subtitle) => edit(row.identity!, { subtitle })} />
                {preview.editable && <Amounts row={row} fields={preview.editable} corrected={!!flow.selection.values?.[row.identity]} onSave={(change) => correct(row.identity!, change)} />}
              </>
            ) : (
              <>
                <span />
                <span className="serif">{row.name}</span>
                <span>{row.subtitle}</span>
              </>
            )}
            {row.flag && <p className="im-flag">{row.flag}</p>}
          </li>
        ))}
      </ul>
      {pages > 1 && (
        <div className="im-pager">
          <button type="button" className="btn small" disabled={at === 0} onClick={() => setPage(at - 1)}>
            Previous
          </button>
          <span className="num">
            {at + 1} of {pages}
          </span>
          <button type="button" className="btn small" disabled={at === pages - 1} onClick={() => setPage(at + 1)}>
            Next
          </button>
        </div>
      )}
      {preview.editable && <p className="ed-hint">Correct a number that looks wrong, or clear it if you don&apos;t know. The filters and the subtitle follow.</p>}
      <p className="ed-hint">Names and subtitles are what others see if you share the pile. Change any that say too much.</p>
    </section>
  );
}

/** Numbers from the file, in the units you chose. */
function Amounts({ row, fields, corrected, onSave }: { row: PreviewRow; fields: EditableDef[]; corrected: boolean; onSave: (change: Record<string, number | null> | null) => void }) {
  return (
    <div className="im-amounts">
      {fields.map((f) => {
        const v = row.facets[f.key];
        const text = typeof v === "number" ? String(Number(v.toFixed(f.digits))) : "";
        return (
          <label key={f.key}>
            {f.label} <EditCell key={`${f.unit}:${text}`} label={`${f.label} of ${row.name}, ${f.unit}`} value={text} amount onSave={(t) => onSave({ [f.key]: t ? readAmount(t)! * f.per : null })} /> {f.unit}
          </label>
        );
      })}
      {corrected && (
        <button type="button" className="lb-link" aria-label={`Use the file's numbers for ${row.name}`} onClick={() => onSave(null)}>
          Use the file&apos;s
        </button>
      )}
    </div>
  );
}

/** A name beside the outline it has, if any. */
function Shaped({ lines, children }: { lines?: number[][]; children: ReactNode }) {
  if (!lines) return children;
  return (
    <span className="im-shaped">
      <svg className="im-outline" viewBox={`-4 -4 ${OUTLINE_SIZE + 8} ${OUTLINE_SIZE + 8}`} aria-hidden>
        {lines.map((l, i) => (
          <path key={i} d={outlinePath(l)} />
        ))}
      </svg>
      {children}
    </span>
  );
}

/** Saved when you leave it, so typing doesn't sort the list under you. */
function EditCell({ label, value, required, amount, onSave }: { label: string; value: string; required?: boolean; amount?: boolean; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  const save = () => {
    const next = text.trim();
    if ((required && !next) || (amount && readAmount(next) === undefined)) return setText(value);
    if (next !== value) onSave(next);
  };
  return <input className="input" inputMode={amount ? "decimal" : undefined} aria-label={label} maxLength={IMPORT_MAX_TEXT} value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}
