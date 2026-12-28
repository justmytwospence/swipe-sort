// What every file reader has to do: create a pile, then update it from a newer file without losing
// what was decided, and without sending anything that isn't a name, a subtitle or an opaque key.
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { adapterOf, emptySelection, readDocument, selectRows, type PreviewRow, type Selection } from "@/client/importAdapters";
import { newSecret, rowKeys } from "@/client/importIdentity";
import { call } from "./support";

export async function readRows(adapter: string, files: File[], selection: Partial<Selection> = {}) {
  const a = adapterOf(adapter);
  expect(a.id).toBe(adapter);
  const docs = await Promise.all(files.map((f) => readDocument(a, f)));
  const s = { ...emptySelection(), ...selection };
  const preview = a.parse(docs, s);
  return { preview, rows: selectRows(preview, s).filter((r) => !r.left).map((r) => r.row) };
}

/** A signed-in pile made and updated through the real API. `sent` is every request body, as text. */
export function pileOf(session: string, adapter: string) {
  const importId = randomUUID();
  const sent: string[] = [];
  let secret: CryptoKey | null = null;
  let pile = "";
  const body = async (rows: PreviewRow[]) => {
    secret ??= (await newSecret())!;
    const keys = await rowKeys(secret, rows.map((r) => r.identity!));
    return rows.map((r, i) => ({ key: keys[i], name: r.name, ...(r.subtitle ? { subtitle: r.subtitle } : {}) }));
  };
  const post = async (path: string, b: object) => {
    sent.push(JSON.stringify(b));
    const r = await call("POST", path, { session, body: b });
    expect([r.status, JSON.stringify(r.body)]).toEqual([path === "/api/imports" ? 201 : 200, expect.anything()]);
    return r.body;
  };
  const get = async () => (await call("GET", `/api/shelves/${pile}`, { session })).body;
  return {
    sent,
    get,
    async create(rows: PreviewRow[]) {
      pile = (await post("/api/imports", { importId, name: "Pile", question: "Which?", adapter, rows: await body(rows) })).id;
    },
    async judge() {
      const s = await get();
      const { a, b } = s.round.prompt;
      const r = await call("POST", `/api/shelves/${pile}/actions`, { session, body: { actionId: randomUUID(), revision: s.shelf.revision, action: { t: "judge", a, b, r: "a" } } });
      expect(r.status).toBe(200);
      return [a, b].map((k: string) => s.entities.find((e: { key: string }) => e.key === k).name as string);
    },
    /** Returns the preview that was applied. */
    async update(rows: PreviewRow[], o: { keepMissing?: boolean } = {}) {
      const b = { pile, rows: await body(rows), ...o };
      const preview = await post(`/api/imports/${importId}/preview`, b);
      await post(`/api/imports/${importId}/refresh`, { ...b, digest: preview.digest, requestId: randomUUID() });
      return preview;
    },
    names: async () => (await get()).entities.map((e: { name: string }) => e.name) as string[],
  };
}
