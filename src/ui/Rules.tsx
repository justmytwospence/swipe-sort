"use client";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Plus, X } from "lucide-react";
import { CLASSIFICATION_LABEL, CLASSIFICATIONS, FORM_LABEL, FORMS, MAX_RULE_DEPTH, STATUS_LABEL, type Book, type Clause, type RuleGroup, type Unit, type WatchStatus } from "@/domain/types";
import { watchStatusesFor, type MediaItem } from "@/domain/media";
import { fieldsFor } from "@/domain/rules";
import { copyForUnit, WATCH_STATUS_LABEL, type UiCopy } from "./copy";

export { WATCH_STATUS_LABEL };
import "./editor.css";

type ListLite = { id: number; name: string };
type Kind = "enum" | "set" | "id" | "shape" | "number" | "date" | "watch";
type Field = Clause["field"];

const FIELDS: { key: Field; label: string; kind: Kind }[] = [
  { key: "form", label: "Form", kind: "enum" },
  { key: "classification", label: "Fiction / Nonfiction", kind: "enum" },
  { key: "genre", label: "Genre", kind: "set" },
  { key: "tag", label: "Tag", kind: "set" },
  { key: "author", label: "Author", kind: "set" },
  { key: "series", label: "Series", kind: "id" },
  { key: "list", label: "Hardcover list", kind: "id" },
  { key: "status", label: "Reading status", kind: "id" },
  { key: "pages", label: "Pages", kind: "number" },
  { key: "releaseYear", label: "Release year", kind: "number" },
  { key: "readCount", label: "Times read", kind: "number" },
  { key: "rating", label: "Your rating", kind: "number" },
  { key: "lastRead", label: "Last read", kind: "date" },
  { key: "dateAdded", label: "Date added", kind: "date" },
  { key: "seriesShape", label: "Series or standalone", kind: "shape" },
  { key: "label", label: "Local label", kind: "set" },
  // Movies, TV and music, in the unit's own words (`fieldLabel`)
  { key: "watchStatus", label: "Watch status", kind: "watch" },
  { key: "showId", label: "Show", kind: "id" },
  { key: "seasonNumber", label: "Season number", kind: "number" },
  { key: "playCount", label: "Times watched", kind: "number" },
  { key: "firstWatched", label: "First watched", kind: "date" },
  { key: "lastWatched", label: "Last watched", kind: "date" },
];
const FIELD = new Map(FIELDS.map((f) => [f.key, f]));
const CANNOT_BE_UNKNOWN = new Set<Field>(["readCount", "playCount", "seasonNumber"]);


/** The rule fields a unit offers, in display order. */
export function fieldOptions(unit: Unit) {
  const allowed = new Set(fieldsFor(unit));
  return FIELDS.filter((f) => allowed.has(f.key)).map((f) => ({ ...f, label: fieldLabel(f.key, unit) }));
}

/** Fields named after what the unit is: "Times played", "Artist". */
const UNIT_WORDS: Partial<Record<Field, "times" | "first" | "last" | "Parent">> = { playCount: "times", firstWatched: "first", lastWatched: "last", showId: "Parent" };

/** A field's visible name (never throws, even for a field this build doesn't know). */
function fieldLabel(f: Field, unit?: Unit): string {
  const word = UNIT_WORDS[f];
  return word && unit ? copyForUnit(unit)[word] : (FIELD.get(f)?.label ?? String(f));
}

export function defaultClause(field: Field): Clause {
  switch (FIELD.get(field)?.kind ?? "set") {
    case "enum":
      return { field, op: "in", values: [] } as Clause;
    case "set":
      return { field, op: "any", values: [] } as Clause;
    case "id":
      return { field, op: "in", values: field === "status" ? [3] : [] } as Clause;
    case "shape":
      return { field: "seriesShape", op: "standalone" };
    case "number":
      return { field, op: "range", min: null, max: null } as Clause;
    case "date":
      return { field, op: "range", from: null, to: null } as Clause;
    case "watch":
      return { field: "watchStatus", op: "any", values: ["watched"] };
  }
}

/** The condition "Add condition" starts with: Read for books, Watched for movies and TV, else the unit's first field. */
export function firstClause(unit: Unit): Clause {
  if (unit === "book") return defaultClause("status");
  const fields = fieldsFor(unit);
  return defaultClause(fields.includes("watchStatus") ? "watchStatus" : (fields[0] ?? "genre"));
}

// ---------------------------------------------------------------- lookups & labels

export type Lookup = { series: Map<number, string>; lists: Map<number, string>; shows?: Map<number, string> };

export function buildLookup(books: Book[], lists: ListLite[], items: MediaItem[] = []): Lookup {
  const series = new Map<number, string>();
  for (const b of books) for (const s of b.series) series.set(s.id, s.name);
  const shows = new Map<number, string>();
  for (const m of items) if (m.show) shows.set(m.show.id, m.show.name);
  return { series, lists: new Map(lists.map((l) => [l.id, l.name])), shows };
}

const list = (xs: string[]) => (xs.length ? (xs.length > 3 ? `${xs.slice(0, 3).join(", ")} +${xs.length - 3}` : xs.join(", ")) : "nothing chosen");

/** A short human sentence for one clause, e.g. “Genre includes any of Fantasy, Sci-fi”. */
export function clauseLabel(c: Clause, lk: Lookup, unit?: Unit): string {
  const name = fieldLabel(c.field, unit);
  switch (c.field) {
    case "form":
      return `${name} is ${list(c.values.map((v) => FORM_LABEL[v as keyof typeof FORM_LABEL] ?? v))}`;
    case "classification":
      return `${name} is ${list(c.values.map((v) => CLASSIFICATION_LABEL[v as keyof typeof CLASSIFICATION_LABEL] ?? v))}`;
    case "genre":
    case "tag":
    case "author":
    case "label":
      return `${name} includes ${c.op === "all" ? "all of" : c.op === "none" ? "none of" : "any of"} ${list(c.values as string[])}`;
    case "series":
      return `${name} ${c.op === "notIn" ? "is not" : "is"} ${list((c.values as number[]).map((id) => lk.series.get(id) ?? `#${id}`))}`;
    case "list":
      return `${name} ${c.op === "notIn" ? "is not" : "is"} ${list((c.values as number[]).map((id) => lk.lists.get(id) ?? `#${id}`))}`;
    case "status":
      return `${name} ${c.op === "notIn" ? "is not" : "is"} ${list((c.values as number[]).map((id) => STATUS_LABEL[id] ?? `#${id}`))}`;
    case "seriesShape":
      return c.op === "standalone" ? "Standalone books" : "Books in a series";
    case "watchStatus":
      return `${name} ${c.op === "none" ? "is none of" : "is"} ${list(c.values.map((v) => WATCH_STATUS_LABEL[v] ?? v))}`;
    case "showId":
      return `${name} ${c.op === "notIn" ? "is not" : "is"} ${list((c.values as number[]).map((id) => lk.shows?.get(id) ?? `#${id}`))}`;
    default: {
      if (c.op === "unknown") return `${name} is unknown`;
      const r = c as { min?: number | null; max?: number | null; from?: string | null; to?: string | null };
      const lo = r.min ?? r.from;
      const hi = r.max ?? r.to;
      if (lo == null && hi == null) return `${name} is known`;
      return `${name} ${lo != null && hi != null ? `between ${lo} and ${hi}` : lo != null ? `from ${lo}` : `up to ${hi}`}`;
    }
  }
}

// ---------------------------------------------------------------- chip typeahead

type Opt<K> = { key: K; label: string; count?: number };

function ChipField<K extends string | number>({
  label,
  values,
  options,
  onChange,
  free,
  fallbackLabel,
}: {
  label: string;
  values: K[];
  options: Opt<K>[];
  onChange: (v: K[]) => void;
  free?: (text: string) => K | null;
  fallbackLabel?: (k: K) => string;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const byKey = useMemo(() => new Map(options.map((o) => [o.key, o])), [options]);
  const chosen = useMemo(() => new Set(values), [values]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out: Opt<K>[] = [];
    for (const o of options) {
      if (chosen.has(o.key)) continue;
      if (needle && !o.label.toLowerCase().includes(needle)) continue;
      out.push(o);
      if (out.length >= 8) break;
    }
    if (free && needle) {
      const k = free(q);
      if (k != null && !chosen.has(k) && !out.some((o) => o.key === k) && !byKey.has(k)) out.push({ key: k, label: `Add “${q.trim()}”` });
    }
    return out;
  }, [q, options, chosen, free, byKey]);
  const add = (k: K) => {
    onChange([...values, k]);
    setQ("");
    setActive(0);
    input.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setOpen(true), setActive((a) => Math.min(a + 1, Math.max(0, shown.length - 1))));
    else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
    else if (e.key === "Enter") {
      if (open && shown[active]) (e.preventDefault(), add(shown[active].key));
    } else if (e.key === "Escape") {
      if (open) (e.stopPropagation(), setOpen(false));
    } else if (e.key === "Backspace" && !q && values.length) onChange(values.slice(0, -1));
  };
  return (
    <div className="rl-chipfield" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <div className="rl-chips" onClick={() => input.current?.focus()}>
        {values.map((k) => (
          <span key={String(k)} className="rl-chip">
            {byKey.get(k)?.label ?? fallbackLabel?.(k) ?? String(k)}
            <button type="button" aria-label={`Remove ${byKey.get(k)?.label ?? String(k)}`} onClick={() => onChange(values.filter((v) => v !== k))}>
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          className="rl-typeahead"
          role="combobox"
          aria-label={label}
          aria-expanded={open && shown.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && shown[active] ? `${id}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          value={q}
          placeholder={values.length ? "" : `Search ${label.toLowerCase()}`}
          onFocus={() => setOpen(true)}
          onChange={(e) => (setQ(e.target.value), setOpen(true), setActive(0))}
          onKeyDown={onKey}
        />
      </div>
      {open && shown.length > 0 && (
        <ul className="rl-pop" role="listbox" id={`${id}-list`}>
          {shown.map((o, i) => (
            <li key={String(o.key)} id={`${id}-${i}`} role="option" aria-selected={i === active} data-active={i === active} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => add(o.key)}>
              <span>{o.label}</span>
              {o.count != null && <em className="num">{o.count}</em>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Toggles<K extends string | number>({ label, values, options, onChange }: { label: string; values: K[]; options: Opt<K>[]; onChange: (v: K[]) => void }) {
  return (
    <div className="rl-toggles" role="group" aria-label={label}>
      {options.map((o) => {
        const on = values.includes(o.key);
        return (
          <button key={String(o.key)} type="button" className="rl-toggle" aria-pressed={on} onClick={() => onChange(on ? values.filter((v) => v !== o.key) : [...values, o.key])}>
            {o.label}
            {o.count != null && <em className="num">{o.count}</em>}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- suggestions

type Suggestions = { genre: Opt<string>[]; tag: Opt<string>[]; author: Opt<string>[]; label: Opt<string>[]; series: Opt<number>[]; list: Opt<number>[]; show: Opt<number>[] };

function useSuggestions(books: Book[], lists: ListLite[], items: MediaItem[]): Suggestions {
  return useMemo(() => {
    const live = books.filter((b) => !b.removed);
    const liveItems = items.filter((m) => !m.removed);
    const tallyOf = <T,>(rows: T[], pick: (b: T) => string[]): Opt<string>[] => {
      const m = new Map<string, { label: string; n: number }>();
      for (const b of rows) for (const v of new Set(pick(b))) {
        const k = v.trim().toLowerCase();
        const cur = m.get(k);
        if (cur) cur.n++;
        else m.set(k, { label: v, n: 1 });
      }
      return [...m.values()].sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)).map((x) => ({ key: x.label, label: x.label, count: x.n }));
    };
    const tally = (pick: (b: Book) => string[]) => tallyOf(live, pick);
    const shows = new Map<number, { name: string; n: number }>();
    for (const m of liveItems) {
      if (!m.show) continue;
      const cur = shows.get(m.show.id);
      if (cur) cur.n++;
      else shows.set(m.show.id, { name: m.show.name, n: 1 });
    }
    const series = new Map<number, { name: string; n: number }>();
    const listCount = new Map<number, number>();
    for (const b of live) {
      for (const s of b.series) {
        const cur = series.get(s.id);
        if (cur) cur.n++;
        else series.set(s.id, { name: s.name, n: 1 });
      }
      for (const l of b.lists) listCount.set(l, (listCount.get(l) ?? 0) + 1);
    }
    return {
      genre: books.length || !items.length ? tally((b) => b.genres) : tallyOf(liveItems, (m) => m.genres),
      tag: tally((b) => b.tags),
      author: tally((b) => b.authors),
      label: tally((b) => b.labels),
      series: [...series].map(([id, s]) => ({ key: id, label: s.name, count: s.n })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      list: lists.map((l) => ({ key: l.id, label: l.name, count: listCount.get(l.id) ?? 0 })).sort((a, b) => a.label.localeCompare(b.label)),
      show: [...shows].map(([id, s]) => ({ key: id, label: s.name, count: s.n })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    };
  }, [books, lists, items]);
}

// ---------------------------------------------------------------- clause row

type Ctx = { sug: Suggestions; unit: Unit; copy: UiCopy };

const num = (s: string) => (s.trim() === "" || Number.isNaN(Number(s)) ? null : Number(s));

function ValueEditor({ clause, onChange, ctx }: { clause: Clause; onChange: (c: Clause) => void; ctx: Ctx }) {
  const kind = FIELD.get(clause.field)?.kind ?? "set";
  const name = fieldLabel(clause.field, ctx.unit);
  if (clause.op === "unknown" || kind === "shape") return null;
  if (clause.field === "watchStatus")
    return (
      <Toggles<WatchStatus>
        label={name}
        values={clause.values}
        options={watchStatusesFor(ctx.unit).map((s) => ({ key: s, label: WATCH_STATUS_LABEL[s] }))}
        onChange={(values) => onChange({ ...clause, values })}
      />
    );
  if (clause.field === "showId")
    return <ChipField<number> label={name} values={clause.values as number[]} options={ctx.sug.show} fallbackLabel={(k) => `${name} #${k}`} onChange={(values) => onChange({ ...clause, values } as Clause)} />;
  if (clause.field === "form")
    return <Toggles label={name} values={clause.values as string[]} options={FORMS.map((f) => ({ key: f as string, label: FORM_LABEL[f] }))} onChange={(values) => onChange({ ...clause, values } as Clause)} />;
  if (clause.field === "classification")
    return <Toggles label={name} values={clause.values as string[]} options={CLASSIFICATIONS.map((f) => ({ key: f as string, label: CLASSIFICATION_LABEL[f] }))} onChange={(values) => onChange({ ...clause, values } as Clause)} />;
  if (clause.field === "status")
    return (
      <Toggles
        label={name}
        values={clause.values as number[]}
        options={Object.entries(STATUS_LABEL).map(([k, v]) => ({ key: Number(k), label: v }))}
        onChange={(values) => onChange({ ...clause, values } as Clause)}
      />
    );
  if (clause.field === "genre" || clause.field === "tag" || clause.field === "author" || clause.field === "label")
    return (
      <ChipField<string>
        label={name}
        values={clause.values as string[]}
        options={ctx.sug[clause.field]}
        free={(t) => (t.trim() ? t.trim() : null)}
        onChange={(values) => onChange({ ...clause, values } as Clause)}
      />
    );
  if (clause.field === "series")
    return <ChipField<number> label="Series" values={clause.values as number[]} options={ctx.sug.series} fallbackLabel={(k) => `Series #${k}`} onChange={(values) => onChange({ ...clause, values } as Clause)} />;
  if (clause.field === "list")
    return <ChipField<number> label="Hardcover list" values={clause.values as number[]} options={ctx.sug.list} fallbackLabel={(k) => `List #${k}`} onChange={(values) => onChange({ ...clause, values } as Clause)} />;
  if (kind === "number") {
    const c = clause as Extract<Clause, { min?: number | null }>;
    const step = clause.field === "rating" ? (ctx.unit === "book" ? 0.5 : 1) : 1;
    const unit =
      clause.field === "pages"
        ? "pages"
        : clause.field === "releaseYear"
          ? "year"
          : clause.field === "rating"
            ? ctx.unit === "book"
              ? "stars"
              : "of 10"
            : clause.field === "seasonNumber"
              ? "season"
              : "times";
    return (
      <div className="rl-range">
        <input className="input" type="number" inputMode="decimal" aria-label={`${name} minimum`} placeholder={`min ${unit}`} step={step} value={c.min ?? ""} onChange={(e) => onChange({ ...c, min: num(e.target.value) } as Clause)} />
        <span aria-hidden>to</span>
        <input className="input" type="number" inputMode="decimal" aria-label={`${name} maximum`} placeholder={`max ${unit}`} step={step} value={c.max ?? ""} onChange={(e) => onChange({ ...c, max: num(e.target.value) } as Clause)} />
      </div>
    );
  }
  const d = clause as Extract<Clause, { from?: string | null }>;
  return (
    <div className="rl-range">
      <input className="input" type="date" aria-label={`${name} from`} value={d.from ?? ""} onChange={(e) => onChange({ ...d, from: e.target.value || null } as Clause)} />
      <span aria-hidden>to</span>
      <input className="input" type="date" aria-label={`${name} until`} value={d.to ?? ""} onChange={(e) => onChange({ ...d, to: e.target.value || null } as Clause)} />
    </div>
  );
}

function opOptions(clause: Clause): { value: string; label: string }[] {
  switch (FIELD.get(clause.field)?.kind ?? "set") {
    case "enum":
      return [{ value: "in", label: "is any of" }];
    case "set":
      return [
        { value: "any", label: "includes any of" },
        { value: "all", label: "includes all of" },
        { value: "none", label: "includes none of" },
      ];
    case "id":
      return [
        { value: "in", label: "is any of" },
        { value: "notIn", label: "is none of" },
      ];
    case "shape":
      return [
        { value: "standalone", label: "is standalone" },
        { value: "inSeries", label: "is part of a series" },
      ];
    case "watch":
      return [
        { value: "any", label: "is any of" },
        { value: "none", label: "is none of" },
      ];
    default:
      return [{ value: "range", label: "is between" }, ...(CANNOT_BE_UNKNOWN.has(clause.field) ? [] : [{ value: "unknown", label: "is unknown" }])];
  }
}

function isIncomplete(c: Clause) {
  return "values" in c && c.values.length === 0;
}

function ClauseRow({ clause, onChange, onRemove, ctx }: { clause: Clause; onChange: (c: Clause) => void; onRemove: () => void; ctx: Ctx }) {
  const ops = opOptions(clause);
  const kind = FIELD.get(clause.field)?.kind ?? "set";
  const fields = fieldOptions(ctx.unit);
  // A saved clause whose field this unit no longer offers still shows (and can be changed or removed).
  const shownFields = fields.some((f) => f.key === clause.field) ? fields : [...fields, { key: clause.field, label: fieldLabel(clause.field, ctx.unit), kind }];
  const setOp = (op: string) => {
    if (kind === "number" || kind === "date") {
      if (op === "unknown") onChange({ field: clause.field, op: "unknown" } as Clause);
      else onChange(defaultClause(clause.field));
    } else onChange({ ...clause, op } as Clause);
  };
  return (
    <div className="rl-clause">
      <div className="rl-clause-head">
        <select className="select rl-select" aria-label="Field" value={clause.field} onChange={(e) => onChange(defaultClause(e.target.value as Field))}>
          {shownFields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
        {ops.length > 1 ? (
          <select className="select rl-select" aria-label="Condition" value={clause.op} onChange={(e) => setOp(e.target.value)}>
            {ops.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="rl-op">{ops[0].label}</span>
        )}
        <button type="button" className="rl-x" aria-label="Remove condition" onClick={onRemove}>
          <X size={16} />
        </button>
      </div>
      <div className="rl-value">
        <ValueEditor clause={clause} onChange={onChange} ctx={ctx} />
        {isIncomplete(clause) && <p className="rl-warn">Select a value to match {ctx.copy.plural}.</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- groups

const MODE_LABEL: Record<RuleGroup["mode"], string> = { all: "matching all of", any: "matching any of", not: "matching none of" };
const CONNECTOR: Record<RuleGroup["mode"], string> = { all: "and", any: "or", not: "nor" };

function GroupEditor({ value, onChange, onRemove, depth, ctx }: { value: RuleGroup; onChange: (g: RuleGroup) => void; onRemove?: () => void; depth: number; ctx: Ctx }) {
  const setChild = (i: number, c: RuleGroup | Clause) => onChange({ ...value, children: value.children.map((x, j) => (j === i ? c : x)) });
  const removeChild = (i: number) => onChange({ ...value, children: value.children.filter((_, j) => j !== i) });
  return (
    <div className={`rl-group ${depth > 1 ? "nested" : ""}`} data-mode={value.mode}>
      <div className="rl-group-head">
        <select className="select rl-select rl-mode" aria-label="How the conditions combine" value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as RuleGroup["mode"] })}>
          {(Object.keys(MODE_LABEL) as RuleGroup["mode"][]).map((m) => (
            <option key={m} value={m}>
              {ctx.copy.Many} {MODE_LABEL[m]}
            </option>
          ))}
        </select>
        {onRemove && (
          <button type="button" className="rl-x" aria-label="Remove group" onClick={onRemove}>
            <X size={16} />
          </button>
        )}
      </div>
      {value.children.length === 0 && <p className="rl-empty">{depth === 1 ? `No conditions yet, so every ${ctx.copy.singular} in your library is included.` : `An empty group matches every ${ctx.copy.singular}.`}</p>}
      <div className="rl-children">
        {value.children.map((c, i) => (
          <div className="rl-item" key={i}>
            <span className="rl-conn" aria-hidden>
              {i > 0 ? CONNECTOR[value.mode] : ""}
            </span>
            {"kind" in c ? (
              <GroupEditor value={c} onChange={(g) => setChild(i, g)} onRemove={() => removeChild(i)} depth={depth + 1} ctx={ctx} />
            ) : (
              <ClauseRow clause={c} onChange={(n) => setChild(i, n)} onRemove={() => removeChild(i)} ctx={ctx} />
            )}
          </div>
        ))}
      </div>
      <div className="rl-add">
        <button type="button" className="btn small quiet" onClick={() => onChange({ ...value, children: [...value.children, firstClause(ctx.unit)] })}>
          <Plus size={14} /> Add condition
        </button>
        <button type="button" className="btn small quiet" disabled={depth >= MAX_RULE_DEPTH} title={depth >= MAX_RULE_DEPTH ? `Groups nest at most ${MAX_RULE_DEPTH} levels` : undefined} onClick={() => onChange({ ...value, children: [...value.children, { kind: "group", mode: "any", children: [] }] })}>
          <Plus size={14} /> Add group
        </button>
      </div>
    </div>
  );
}

const NO_ITEMS: MediaItem[] = [];

export function Rules(p: { value: RuleGroup; onChange: (r: RuleGroup) => void; books: Book[]; lists: { id: number; name: string }[]; unit?: Unit; items?: MediaItem[] }) {
  const unit = p.unit ?? "book";
  const sug = useSuggestions(unit === "book" ? p.books : [], p.lists, unit === "book" ? NO_ITEMS : (p.items ?? NO_ITEMS));
  const ctx = useMemo(() => ({ sug, unit, copy: copyForUnit(unit) }), [sug, unit]);
  return (
    <div className="rl">
      <GroupEditor value={p.value} onChange={p.onChange} depth={1} ctx={ctx} />
    </div>
  );
}
