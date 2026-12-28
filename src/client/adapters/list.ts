import type { ImportAdapter, PreviewRow } from "../importAdapters";
import { buildRows, columnLabels, detectMapping, type Sheet } from "../import";

const ID = ["id", "uuid", "guid", "key", "item id", "item_id"];

/** Any list with a name per row: the reader for updating a pile made from one. */
export const listAdapter: ImportAdapter = {
  id: "list",
  label: "A list",
  hint: "Each row becomes one item to rank.",
  accept: ".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  multiple: false,
  fields: [
    { key: "name", label: "Name", required: true },
    { key: "subtitle", label: "Subtitle" },
    { key: "image", label: "Image URL" },
    { key: "id", label: "ID" },
  ],
  detect(headers) {
    const sheet: Sheet = { rows: [headers], lines: [1], width: headers.length };
    const id = headers.findIndex((h) => ID.includes(h.trim().toLowerCase()));
    return { ...detectMapping(sheet, true), id: id >= 0 ? id : null };
  },
  parse(docs) {
    const rows: PreviewRow[] = [];
    const errors: string[] = [];
    const notes: string[] = [];
    for (const d of docs) {
      if (!d.sheet) continue;
      const m = d.mapping;
      const built = buildRows(d.sheet, d.header, { name: m.name ?? null, subtitle: m.subtitle ?? null, image: m.image ?? null });
      const bad = new Set(built.errors.map((e) => e.line));
      const kept = d.sheet.rows.map((cells, i) => ({ cells, line: d.sheet!.lines[i] })).slice(d.header ? 1 : 0).filter((r) => !bad.has(r.line));
      const ids = m.id == null ? null : kept.map((r) => (r.cells[m.id!] ?? "").trim());
      const problem = ids && idProblem(ids, kept.map((r) => r.line), columnLabels(d.sheet, d.header)[m.id!]);
      if (problem) errors.push(problem);
      const seen = new Map<string, number>();
      built.rows.forEach((r, i) => {
        // Without ids, the text and which of its duplicates it is: enough once you have matched them.
        const text = JSON.stringify([r.name.normalize("NFC"), r.subtitle ?? ""]);
        const n = (seen.get(text) ?? 0) + 1;
        seen.set(text, n);
        rows.push({ identity: ids ? `id:${ids[i]}` : `text:${text}:${n}`, name: r.name, subtitle: r.subtitle ?? null, ...(r.imageUrl ? { imageUrl: r.imageUrl } : {}), facets: {} });
      });
      if (built.errors.length) notes.push(`${built.errors.length} ${built.errors.length === 1 ? "row is" : "rows are"} left out: ${built.errors.slice(0, 5).map((e) => `row ${e.line}, ${e.message.toLowerCase().replace(/\.$/, "")}`).join("; ")}.`);
    }
    return { rows, choices: [], filters: [], suggestions: [], summary: `${rows.length.toLocaleString()} ${rows.length === 1 ? "item" : "items"}`, notes, errors, questions: [] };
  },
};

/** An ID column identifies every row, once. */
export function idProblem(ids: string[], lines: number[], column: string): string | null {
  const seen = new Map<string, number>();
  for (const [i, id] of ids.entries()) {
    if (!id) return `Row ${lines[i]} has nothing in “${column}”. An ID column needs a value in every row.`;
    const first = seen.get(id);
    if (first != null) return `Rows ${first} and ${lines[i]} have the same ID in “${column}”. Each row needs its own.`;
    seen.set(id, lines[i]);
  }
  return null;
}
