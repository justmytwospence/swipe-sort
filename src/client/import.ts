"use client";
// File import, browser side: read a CSV, TSV or the first sheet of an .xlsx file into rows of text,
// map columns by index, and build only the mapped rows that `POST /api/imports` accepts. The file
// itself and every unmapped cell stay in the browser. Parsers load on demand.

import {
  IMPORT_MAX_BODY_BYTES,
  IMPORT_MAX_COLUMNS,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ROWS,
  IMPORT_MAX_WORKBOOK_BYTES,
  IMPORT_MIN_ROWS,
  importImageUrl,
  importRowError,
  type ImportRequest,
  type ImportRow,
} from "@/domain/import";

/** A problem with the file as a whole; its message is shown as is. */
export class ImportFileError extends Error {}

export type FileKind = "csv" | "tsv" | "xlsx";

/** The parsed sheet: text cells, fully blank rows dropped, with each row's 1-based position in the file. */
export type Sheet = { rows: string[][]; lines: number[]; width: number };

/** Mapped column indexes; only `name` is required. */
export type Mapping = { name: number | null; subtitle: number | null; image: number | null };

export type RowProblem = { line: number; message: string };

/** What a mapping produces: valid rows (in file order), row-specific problems and the data row count. */
export type Built = { rows: ImportRow[]; errors: RowProblem[]; total: number };

const MB = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;

export function fileKind(name: string): FileKind | "xls" | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "csv" || ext === "txt") return "csv";
  if (ext === "tsv" || ext === "tab") return "tsv";
  if (ext === "xlsx") return "xlsx";
  if (ext === "xls") return "xls";
  return null;
}

/** The file name without its extension, for the default pile name. */
export function fileStem(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

async function bytesOf(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(new ImportFileError("This file couldn't be read."));
    r.readAsArrayBuffer(file);
  });
}

/** Read a chosen file into a sheet, or throw an `ImportFileError` that says what to do. Logs that are rolled up before importing may raise the limits. */
export async function readImportFile(file: Blob & { name: string }, { maxBytes = IMPORT_MAX_FILE_BYTES, maxRows = IMPORT_MAX_ROWS } = {}): Promise<Sheet> {
  const kind = fileKind(file.name);
  if (kind === "xls") throw new ImportFileError("Old .xls workbooks can't be read. Open it in your spreadsheet app, save it as .xlsx, and choose that file.");
  if (!kind) throw new ImportFileError("Choose a .csv, .tsv or .xlsx file.");
  if (file.size > maxBytes) throw new ImportFileError(`This file is larger than ${MB(maxBytes)}. Keep only the columns and rows you want to rank, then try again.`);
  const bytes = await bytesOf(file);
  const raw = kind === "xlsx" ? await parseXlsx(bytes) : await parseDelimited(bytes, kind);
  return toSheet(raw, maxRows);
}

/** Drop fully blank rows, check the size limits, and square nothing up: short rows stay short. */
export function toSheet(raw: string[][], maxRows = IMPORT_MAX_ROWS): Sheet {
  const rows: string[][] = [];
  const lines: number[] = [];
  let width = 0;
  raw.forEach((r, i) => {
    if (!r.some((c) => c.trim() !== "")) return;
    // Trailing empty cells don't make a column.
    let w = r.length;
    while (w > 0 && r[w - 1].trim() === "") w--;
    width = Math.max(width, w);
    rows.push(r.slice(0, w));
    lines.push(i + 1);
  });
  if (!rows.length) throw new ImportFileError("This file has no rows.");
  if (width > IMPORT_MAX_COLUMNS) throw new ImportFileError(`This file has ${width} columns. Files can have at most ${IMPORT_MAX_COLUMNS}; remove the ones you don't need.`);
  if (rows.length > maxRows + 1) {
    const advice = maxRows === IMPORT_MAX_ROWS ? `A pile can hold at most ${IMPORT_MAX_ROWS.toLocaleString()} items.` : "Split it, or remove rows you don't need.";
    throw new ImportFileError(`This file has more than ${maxRows.toLocaleString()} rows. ${advice}`);
  }
  return { rows, lines, width };
}

// ---------------------------------------------------------------------------
// CSV and TSV

export async function parseDelimited(bytes: Uint8Array, kind: "csv" | "tsv"): Promise<string[][]> {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ImportFileError("This file isn't UTF-8 text. Save it as “CSV UTF-8” (or UTF-8 tab-separated text) and try again.");
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes("\u0000")) throw new ImportFileError("This doesn't look like a text file. Choose a .csv, .tsv or .xlsx file.");
  const { default: Papa } = await import("papaparse");
  const out = Papa.parse<string[]>(text, { delimiter: kind === "tsv" ? "\t" : "", header: false, skipEmptyLines: false, dynamicTyping: false });
  const fatal = out.errors.find((e) => e.type === "Quotes");
  if (fatal) throw new ImportFileError(`This file couldn't be read: a quoted value near row ${(fatal.row ?? 0) + 1} never closes.`);
  return out.data.map((r) => (Array.isArray(r) ? r.map((c) => (c == null ? "" : String(c))) : []));
}

// ---------------------------------------------------------------------------
// XLSX (first worksheet)

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

/**
 * Check a workbook's zip directory before unpacking anything: it must be a zip (not an encrypted or
 * legacy OLE file), no entry may be encrypted, and the entries may not unpack to more than 32 MB.
 */
export function checkWorkbook(b: Uint8Array): void {
  const ole = b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
  if (ole) throw new ImportFileError("This workbook is password-protected or in the old Excel format. Save an unprotected copy as .xlsx and try again.");
  if (!(b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04)) throw new ImportFileError("This isn't a valid .xlsx workbook.");
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (u32(b, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ImportFileError("This isn't a valid .xlsx workbook.");
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50) throw new ImportFileError("This isn't a valid .xlsx workbook.");
    const flags = u16(b, p + 8);
    const size = u32(b, p + 24);
    if (flags & 1) throw new ImportFileError("This workbook is password-protected. Save an unprotected copy as .xlsx and try again.");
    if (size === 0xffffffff) throw new ImportFileError(`This workbook is too large to open here (over ${MB(IMPORT_MAX_WORKBOOK_BYTES)} unpacked).`);
    total += size;
    if (total > IMPORT_MAX_WORKBOOK_BYTES) throw new ImportFileError(`This workbook is too large to open here (over ${MB(IMPORT_MAX_WORKBOOK_BYTES)} unpacked). Keep only the sheet and columns you need.`);
    p += 46 + u16(b, p + 28) + u16(b, p + 30) + u16(b, p + 32);
  }
}

function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

/** The first worksheet's cached cell values. Formulas are never evaluated; external links are never loaded. */
export async function parseXlsx(bytes: Uint8Array): Promise<string[][]> {
  checkWorkbook(bytes);
  const { readSheet } = await import("read-excel-file/browser");
  let data: unknown[][];
  try {
    data = (await readSheet(bytes, 1)) as unknown[][];
  } catch {
    throw new ImportFileError("This workbook couldn't be read. Open it in your spreadsheet app, save it again as .xlsx, and try once more.");
  }
  return data.map((r) => r.map(cellText));
}

// ---------------------------------------------------------------------------
// Mapping

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const NAME = ["name", "title", "itemname", "itemtitle"];
const SUBTITLE = ["subtitle", "author", "authors", "artist", "director", "creator", "by", "year", "releaseyear"];
const IMAGE = ["image", "imageurl", "poster", "posterurl", "img", "cover", "coverurl", "artwork"];
const KNOWN = new Set([...NAME, ...SUBTITLE, ...IMAGE]);

const find = (labels: string[], names: string[]) => {
  const ns = labels.map(norm);
  for (const n of names) {
    const i = ns.indexOf(n);
    if (i >= 0) return i;
  }
  return null;
};

/** True when the first row names columns this mapper knows (name, title, author, image…). */
export function looksLikeHeader(first: string[]): boolean {
  return first.some((c) => KNOWN.has(norm(c)));
}

/** Spreadsheet column letters: A, B, …, Z, AA. */
export function columnLetter(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** One label per column: the header text (duplicates numbered) or “Column A”. */
export function columnLabels(sheet: Sheet, header: boolean): string[] {
  const first = header ? (sheet.rows[0] ?? []) : [];
  const seen = new Map<string, number>();
  return Array.from({ length: sheet.width }, (_, i) => {
    const raw = (first[i] ?? "").trim().slice(0, 60);
    const base = raw || `Column ${columnLetter(i)}`;
    const n = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), n);
    return n > 1 ? `${base} (${n})` : base;
  });
}

/** Columns by header name (the first of duplicates wins); without a header, the first column is the name. */
export function detectMapping(sheet: Sheet, header: boolean): Mapping {
  if (!header) return { name: sheet.width ? 0 : null, subtitle: null, image: null };
  const labels = (sheet.rows[0] ?? []).slice(0, sheet.width);
  const name = find(labels, NAME) ?? (labels.findIndex((l) => /name|title/i.test(l)) >= 0 ? labels.findIndex((l) => /name|title/i.test(l)) : 0);
  const pick = (names: string[]) => {
    const i = find(labels, names);
    return i === name ? null : i;
  };
  return { name, subtitle: pick(SUBTITLE), image: pick(IMAGE) };
}

/** The mapped rows: valid ones in file order, and one message per row that can't be imported. */
export function buildRows(sheet: Sheet, header: boolean, mapping: Mapping): Built {
  const data = header ? sheet.rows.slice(1) : sheet.rows;
  const lines = header ? sheet.lines.slice(1) : sheet.lines;
  const rows: ImportRow[] = [];
  const errors: RowProblem[] = [];
  const at = (r: string[], i: number | null) => (i == null ? "" : (r[i] ?? "").trim());
  data.forEach((r, k) => {
    const name = at(r, mapping.name);
    const subtitle = at(r, mapping.subtitle);
    const image = at(r, mapping.image);
    const problem = mapping.name == null ? "Choose the column with each item's name." : importRowError({ name, subtitle, imageUrl: image });
    if (problem) {
      errors.push({ line: lines[k], message: problem });
      return;
    }
    const url = image ? importImageUrl(image) : null;
    rows.push({ name, ...(subtitle ? { subtitle } : {}), ...(url ? { imageUrl: url } : {}) });
  });
  return { rows, errors, total: data.length };
}

/** The request body: only the mapped fields of the valid rows. */
export function buildRequest(o: { importId: string; name: string; question: string; rows: ImportRow[] }): ImportRequest {
  return { importId: o.importId, name: o.name.trim().slice(0, 80).trim(), question: o.question.trim().slice(0, 160), rows: o.rows };
}

export const requestBytes = (req: ImportRequest) => new TextEncoder().encode(JSON.stringify(req)).length;

/** A message when the request can't be sent as is (too few or many rows, too large, missing name). */
export function requestProblem(req: ImportRequest): string | null {
  if (!req.name) return "Give the pile a name.";
  if (req.question.length < 3) return "The question needs at least 3 characters.";
  if (req.rows.length < IMPORT_MIN_ROWS) return `A pile needs at least ${IMPORT_MIN_ROWS} items with a name.`;
  if (req.rows.length > IMPORT_MAX_ROWS) return `A pile can hold at most ${IMPORT_MAX_ROWS.toLocaleString()} items.`;
  if (requestBytes(req) > IMPORT_MAX_BODY_BYTES) return `The mapped columns come to more than ${MB(IMPORT_MAX_BODY_BYTES)}. Map fewer columns or shorten long values.`;
  return null;
}
