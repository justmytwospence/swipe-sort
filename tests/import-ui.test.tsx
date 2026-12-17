// @vitest-environment jsdom
// File import in the browser: parsing CSV, TSV and real .xlsx workbooks, column mapping, limits,
// the preview, and the request the Import file screen sends (only mapped cells, one id per file).
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { crc32 } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildRequest,
  buildRows,
  checkWorkbook,
  columnLabels,
  detectMapping,
  fileStem,
  ImportFileError,
  looksLikeHeader,
  readImportFile,
  requestProblem,
  toSheet,
  type Sheet,
} from "@/client/import";
import { IMPORT_MAX_BODY_BYTES, IMPORT_MAX_FILE_BYTES, ImportRequest } from "@/domain/import";
import { installDomPolyfills } from "./ui-support";

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/new",
}));

installDomPolyfills();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  nav.push.mockReset();
});

// ------------------------------------------------------------------ fixtures

const enc = new TextEncoder();
const file = (parts: (string | Uint8Array)[], name: string) => new File(parts as BlobPart[], name);
const read = (text: string, name = "list.csv") => readImportFile(file([text], name));

/** Rejects with an ImportFileError whose message matches. */
async function rejects(p: Promise<unknown>, message: RegExp) {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ImportFileError);
  expect((err as Error).message).toMatch(message);
}

// A minimal but real .xlsx: a stored (uncompressed) zip of the parts Excel writes, built here.
type Entry = { name: string; data: Uint8Array; flags?: number; fakeSize?: number };

function zip(entries: Entry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const crc = crc32(e.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, e.flags ?? 0, true);
    local.setUint16(8, 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, e.data.length, true);
    local.setUint32(22, e.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, e.data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, e.flags ?? 0, true);
    cd.setUint16(10, 0, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, e.data.length, true);
    cd.setUint32(24, e.fakeSize ?? e.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + e.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of all) (out.set(c, p), (p += c.length));
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A workbook whose first sheet holds `rows` (strings become shared strings, numbers stay numbers). */
function xlsx(rows: (string | number | { formula: string; value: number })[][], o: { second?: boolean; tweak?: (e: Entry[]) => Entry[] } = {}): Uint8Array {
  const strings: string[] = [];
  const sid = (s: string) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1);
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheet = (data: typeof rows) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data
      .map(
        (r, ri) =>
          `<row r="${ri + 1}">${r
            .map((v, ci) => {
              const ref = `${col(ci)}${ri + 1}`;
              if (typeof v === "string") return `<c r="${ref}" t="s"><v>${sid(v)}</v></c>`;
              if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
              return `<c r="${ref}"><f>${esc(v.formula)}</f><v>${v.value}</v></c>`;
            })
            .join("")}</row>`,
      )
      .join("")}</sheetData></worksheet>`;
  const first = sheet(rows);
  const second = o.second ? sheet([["Not this sheet"], ["Nope"]]) : null;
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`;
  const W = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  let entries: Entry[] = [
    {
      name: "[Content_Types].xml",
      data: enc.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
      ),
    },
    { name: "_rels/.rels", data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${W}/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    {
      name: "xl/workbook.xml",
      data: enc.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${W}"><sheets><sheet name="List" sheetId="1" r:id="rId1"/>${second ? `<sheet name="Other" sheetId="2" r:id="rId3"/>` : ""}</sheets></workbook>`,
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: enc.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${W}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${W}/sharedStrings" Target="sharedStrings.xml"/>${second ? `<Relationship Id="rId3" Type="${W}/worksheet" Target="worksheets/sheet2.xml"/>` : ""}</Relationships>`,
      ),
    },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(first) },
    ...(second ? [{ name: "xl/worksheets/sheet2.xml", data: enc.encode(second) }] : []),
    { name: "xl/sharedStrings.xml", data: enc.encode(sst) },
  ];
  if (o.tweak) entries = o.tweak(entries);
  return zip(entries);
}

const sheetOf = (rows: string[][]): Sheet => toSheet(rows);

// ------------------------------------------------------------------ parsing

describe("reading files", () => {
  it("parses quoted CSV fields with commas, quotes and line breaks", async () => {
    const s = await read('Title,Author\n"Dune, Part One","Herbert, Frank"\n"Say ""hi""",x\n"Two\nlines",y\n');
    expect(s.rows).toEqual([
      ["Title", "Author"],
      ["Dune, Part One", "Herbert, Frank"],
      ['Say "hi"', "x"],
      ["Two\nlines", "y"],
    ]);
  });

  it("parses TSV by tab even when cells contain commas", async () => {
    const s = await read("Name\tNote\nA, the first\tone\nB\ttwo\n", "list.tsv");
    expect(s.rows).toEqual([
      ["Name", "Note"],
      ["A, the first", "one"],
      ["B", "two"],
    ]);
  });

  it("strips a UTF-8 byte order mark so the first header is still recognised", async () => {
    const s = await read("\uFEFFTitle,Year\nAlien,1979\nHeat,1995\n");
    expect(s.rows[0]).toEqual(["Title", "Year"]);
    expect(looksLikeHeader(s.rows[0])).toBe(true);
    expect(detectMapping(s, true)).toEqual({ name: 0, subtitle: 1, image: null });
  });

  it("treats a file without known headers as headerless and maps the first column", async () => {
    const s = await read("Alpha,red\nBeta,blue\n\n,\nGamma,green\n");
    expect(s.rows).toHaveLength(3); // fully blank rows are ignored
    expect(s.lines).toEqual([1, 2, 5]);
    expect(looksLikeHeader(s.rows[0])).toBe(false);
    const m = detectMapping(s, false);
    expect(m).toEqual({ name: 0, subtitle: null, image: null });
    expect(columnLabels(s, false)).toEqual(["Column A", "Column B"]);
    expect(buildRows(s, false, m).rows.map((r) => r.name)).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("numbers duplicate column names, maps by index and keeps duplicate titles", async () => {
    const s = await read("Title,Title,Poster\nAlien,first,https://img.example/a.jpg\nAlien,second,\n");
    expect(columnLabels(s, true)).toEqual(["Title", "Title (2)", "Poster"]);
    const m = detectMapping(s, true);
    expect(m).toEqual({ name: 0, subtitle: null, image: 2 });
    const built = buildRows(s, true, { ...m, subtitle: 1 });
    expect(built.rows).toEqual([
      { name: "Alien", subtitle: "first", imageUrl: "https://img.example/a.jpg" },
      { name: "Alien", subtitle: "second" },
    ]);
  });

  it("reads the first sheet of a real .xlsx workbook, with cached formula values and numbers as text", async () => {
    const bytes = xlsx(
      [
        ["Album", "Artist", "Year", "Image URL"],
        ["Blue", "Joni Mitchell", { formula: "1970+1", value: 1971 }, "https://img.example/blue.jpg"],
        ["Kid A", "Radiohead", 2000, ""],
      ],
      { second: true },
    );
    const s = await readImportFile(file([bytes], "albums.xlsx"));
    expect(s.rows).toEqual([
      ["Album", "Artist", "Year", "Image URL"],
      ["Blue", "Joni Mitchell", "1971", "https://img.example/blue.jpg"],
      ["Kid A", "Radiohead", "2000"],
    ]);
    const m = detectMapping(s, true);
    // No name/title header: the first column; Artist is a subtitle; Image URL the image.
    expect(m).toEqual({ name: 0, subtitle: 1, image: 3 });
    expect(buildRows(s, true, m).rows).toEqual([
      { name: "Blue", subtitle: "Joni Mitchell", imageUrl: "https://img.example/blue.jpg" },
      { name: "Kid A", subtitle: "Radiohead" },
    ]);
  });
});

describe("rejecting files", () => {
  it("explains legacy .xls, unknown types and oversized files", async () => {
    await rejects(read("a,b", "old.xls"), /save it as \.xlsx/i);
    await rejects(read("a,b", "notes.pdf"), /\.csv, \.tsv or \.xlsx/);
    const big = file([new Uint8Array(IMPORT_MAX_FILE_BYTES + 1)], "big.csv");
    await rejects(readImportFile(big), /larger than 5 MB/);
  });

  it("refuses text that isn't UTF-8 and quotes that never close", async () => {
    await rejects(readImportFile(file([new Uint8Array([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0xe9, 0x74, 0xe9, 0x0a])], "latin1.csv")), /isn't UTF-8/);
    await rejects(read('Name\n"never closed\n'), /never closes/);
  });

  it("refuses encrypted, legacy, broken and oversized workbooks before parsing", async () => {
    const ole = new Uint8Array(512);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await rejects(readImportFile(file([ole], "secret.xlsx")), /password-protected or in the old Excel format/);
    await rejects(readImportFile(file(["just text"], "fake.xlsx")), /isn't a valid \.xlsx/);
    const encrypted = xlsx([["Name"], ["A"], ["B"]], { tweak: (es) => es.map((e) => (e.name.endsWith("sheet1.xml") ? { ...e, flags: 1 } : e)) });
    expect(() => checkWorkbook(encrypted)).toThrow(/password-protected/);
    const bomb = xlsx([["Name"], ["A"], ["B"]], { tweak: (es) => es.map((e) => (e.name.endsWith("sheet1.xml") ? { ...e, fakeSize: 33 * 1024 * 1024 } : e)) });
    await rejects(readImportFile(file([bomb], "bomb.xlsx")), /over 32 MB unpacked/);
  });

  it("enforces the column and row limits", () => {
    expect(() => sheetOf([Array.from({ length: 101 }, (_, i) => `c${i}`)])).toThrow(/at most 100/);
    expect(() => sheetOf(Array.from({ length: 5002 }, (_, i) => [`Row ${i}`]))).toThrow(/more than 5,000 rows/);
    expect(() => sheetOf([["", " "], []])).toThrow(/no rows/);
    expect(sheetOf(Array.from({ length: 5001 }, (_, i) => [`Row ${i}`])).rows).toHaveLength(5001);
  });
});

describe("mapped rows and the request", () => {
  const s = () => sheetOf([["Name", "Image", "Private notes"], ["Good", "https://img.example/g.png", "secret one"], ["", "https://img.example/x.png", "secret two"], ["Bad image", "http://img.example/b.png", ""], ["Creds", "https://u:p@img.example/c.png", ""], ["x".repeat(201), "", ""], ["Fine", "", "secret three"]]);

  it("lists row-specific problems by file row and keeps only valid rows", () => {
    const built = buildRows(s(), true, { name: 0, subtitle: null, image: 1 });
    expect(built.total).toBe(6);
    expect(built.rows).toEqual([{ name: "Good", imageUrl: "https://img.example/g.png" }, { name: "Fine" }]);
    expect(built.errors.map((e) => e.line)).toEqual([3, 4, 5, 6]);
    expect(built.errors[0].message).toMatch(/Name is missing/);
    expect(built.errors[1].message).toMatch(/https/);
    expect(built.errors[2].message).toMatch(/password/);
    expect(built.errors[3].message).toMatch(/longer than 200/);
  });

  it("sends only mapped fields, never unmapped cells, and passes the shared schema", () => {
    const built = buildRows(s(), true, { name: 0, subtitle: null, image: 1 });
    const req = buildRequest({ importId: "11111111-1111-4111-8111-111111111111", name: "  My list  ", question: "Which do you prefer?", rows: built.rows });
    expect(JSON.stringify(req)).not.toMatch(/secret/);
    expect(req.name).toBe("My list");
    expect(ImportRequest.safeParse(req).success).toBe(true);
    expect(requestProblem(req)).toBeNull();
  });

  it("checks the item count, the name, the question and the serialized size", () => {
    const base = { importId: "11111111-1111-4111-8111-111111111111", name: "List", question: "Which do you prefer?" };
    expect(requestProblem(buildRequest({ ...base, rows: [{ name: "Only one" }] }))).toMatch(/at least 2/);
    expect(requestProblem(buildRequest({ ...base, rows: Array.from({ length: 5001 }, (_, i) => ({ name: `R${i}` })) }))).toMatch(/at most 5,000/);
    expect(requestProblem(buildRequest({ ...base, name: "   ", rows: [{ name: "a" }, { name: "b" }] }))).toMatch(/name/);
    const long = Array.from({ length: 5000 }, (_, i) => ({ name: `${"n".repeat(190)}${i}`, subtitle: "s".repeat(200), imageUrl: `https://img.example/${"p".repeat(500)}/${i}` }));
    const req = buildRequest({ ...base, rows: long });
    expect(JSON.stringify(req).length).toBeGreaterThan(IMPORT_MAX_BODY_BYTES);
    expect(requestProblem(req)).toMatch(/more than 4 MB/);
    expect(buildRequest({ ...base, name: "n".repeat(100), rows: [] }).name).toHaveLength(80);
    expect(fileStem("Best albums 2024.xlsx")).toBe("Best albums 2024");
  });
});

// ------------------------------------------------------------------ the Import file screen

describe("Import file screen", () => {
  type Call = { url: string; body: unknown };
  let calls: Call[];
  let replies: (() => Response)[];

  beforeEach(() => {
    calls = [];
    replies = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("/api/imports")) {
        calls.push({ url, body: JSON.parse(String(init?.body)) });
        const next = replies.shift();
        if (next) return next();
      }
      if (url.startsWith("/api/shelves")) return new Response(JSON.stringify({ shelves: [] }), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
  });

  async function choose(text: string, name = "Favorite games.csv") {
    const { ImportPile } = await import("@/ui/ImportPile");
    render(<ImportPile />);
    fireEvent.change(screen.getByLabelText("Choose a file to import"), { target: { files: [file([text], name)] } });
    await screen.findByRole("heading", { name: "Preview" });
  }

  const CSV = ["Title,Platform,Cover,My notes", "Hades,PC,https://img.example/h.png,secret A", "Celeste,Switch,,secret B", ",PC,,secret C", "Tetris,GB,ftp://img.example/t.png,secret D", "Portal,PC,,", "Braid,PC,,", "Inside,PC,,"].join("\n");

  it("detects the columns, previews five rows and the total, lists row errors, and defaults the name", async () => {
    await choose(CSV);
    expect((screen.getByLabelText("Name column") as HTMLSelectElement).value).toBe("0");
    expect((screen.getByLabelText("Subtitle column") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Image URL column") as HTMLSelectElement).value).toBe("2");
    expect((screen.getByLabelText("First row is a header") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/2 rows are left out/)).toBeTruthy();
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(6); // header + five
    expect(screen.getByText("5", { selector: "b" })).toBeTruthy();
    const errors = screen.getByRole("group", { name: "Rows left out" });
    expect(within(errors).getByText("Row 4")).toBeTruthy();
    expect(within(errors).getByText("Row 5")).toBeTruthy();
    expect((screen.getByLabelText("Pile name") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Pile name") as HTMLInputElement).placeholder).toBe("Favorite games");
    expect((screen.getByLabelText("Question") as HTMLInputElement).value).toBe("Which do you prefer?");
    expect(screen.getByText(/lets those sites see your IP address/)).toBeTruthy();
    // No image is fetched before the pile exists.
    expect(document.querySelector("img")).toBeNull();

    fireEvent.change(screen.getByLabelText("Subtitle column"), { target: { value: "1" } });
    expect(within(screen.getByRole("table")).getAllByText("PC").length).toBeGreaterThan(0);
  });

  it("the header toggle turns the first row into data", async () => {
    await choose("Alpha\nBeta\nGamma\n", "plain.csv");
    expect((screen.getByLabelText("First row is a header") as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("3", { selector: "b" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("First row is a header"));
    expect(screen.getByText("2", { selector: "b" })).toBeTruthy();
    expect((screen.getByLabelText("Name column") as HTMLSelectElement).options[0].textContent).toBe("Alpha");
  });

  it("creates the pile with only mapped cells, retries with the same id, then opens it", async () => {
    replies.push(() => new Response(JSON.stringify({ error: "error", message: "Something went wrong" }), { status: 500 }));
    replies.push(() => new Response(JSON.stringify({ id: "22222222-2222-4222-8222-222222222222" }), { status: 201 }));
    await choose(CSV);
    fireEvent.change(screen.getByLabelText("Pile name"), { target: { value: "  Games I love  " } });
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await screen.findByText("Something went wrong");
    expect(nav.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/s/22222222-2222-4222-8222-222222222222"));

    expect(calls).toHaveLength(2);
    const [first, second] = calls.map((c) => c.body as { importId: string; name: string; question: string; rows: Record<string, string>[] });
    expect(second.importId).toBe(first.importId);
    expect(first.importId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.name).toBe("Games I love");
    expect(first.rows).toEqual([
      { name: "Hades", imageUrl: "https://img.example/h.png" },
      { name: "Celeste" },
      { name: "Portal" },
      { name: "Braid" },
      { name: "Inside" },
    ]);
    const sent = JSON.stringify(calls.map((c) => c.body));
    expect(sent).not.toMatch(/secret|Switch|Platform|My notes/);
    expect(ImportRequest.safeParse(first).success).toBe(true);
  });

  it("a new file gets a new import id", async () => {
    replies.push(() => new Response(JSON.stringify({ error: "error", message: "Nope" }), { status: 500 }));
    replies.push(() => new Response(JSON.stringify({ error: "error", message: "Nope again" }), { status: 500 }));
    await choose("Name\nA\nB\n", "one.csv");
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await screen.findByText("Nope");
    fireEvent.change(screen.getByLabelText("Choose a file to import"), { target: { files: [file(["Name\nC\nD\n"], "two.csv")] } });
    await waitFor(() => expect((screen.getByLabelText("Pile name") as HTMLInputElement).placeholder).toBe("two"));
    expect((calls[0].body as { name: string }).name).toBe("one");
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await screen.findByText("Nope again");
    expect((calls[0].body as { importId: string }).importId).not.toBe((calls[1].body as { importId: string }).importId);
    expect((calls[1].body as { name: string }).name).toBe("two");
  });

  it("keeps a custom name across files and restores the default when cleared", async () => {
    replies.push(() => new Response(JSON.stringify({ error: "error", message: "Nope" }), { status: 500 }));
    replies.push(() => new Response(JSON.stringify({ error: "error", message: "Again" }), { status: 500 }));
    await choose("Name\nA\nB\n", "one.csv");
    fireEvent.change(screen.getByLabelText("Pile name"), { target: { value: "  Custom  " } });
    fireEvent.change(screen.getByLabelText("Choose a file to import"), { target: { files: [file(["Name\nC\nD\n"], "two.csv")] } });
    await waitFor(() => expect((screen.getByLabelText("Pile name") as HTMLInputElement).placeholder).toBe("two"));
    expect((screen.getByLabelText("Pile name") as HTMLInputElement).value).toBe("  Custom  ");
    fireEvent.click(screen.getByRole("button", { name: "Create pile" }));
    await screen.findByText("Nope");
    expect((calls[0].body as { name: string }).name).toBe("Custom");
    fireEvent.change(screen.getByLabelText("Pile name"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Again");
    expect((calls[1].body as { name: string }).name).toBe("two");
  });

  it("blocks creation with fewer than two items and shows file errors in place", async () => {
    await choose("Name\nOnly\n", "short.csv");
    expect(screen.getByText(/at least 2 items/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Create pile" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Choose a file to import"), { target: { files: [file(["x"], "old.xls")] } });
    await screen.findByText(/save it as \.xlsx/i);
    expect(calls).toHaveLength(0);
  });
});
