"use client";
// A database with one store of things kept on this device. Without IndexedDB, or when it fails, nothing
// is kept and reads find nothing.

type Tx = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest) => Promise<T | undefined>;

export function localStore(name: string, store: string, index?: string): Tx {
  const open = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    return new Promise<IDBDatabase | null>((resolve) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const s = req.result.createObjectStore(store);
        if (index) s.createIndex(index, index);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    }).catch(() => null);
  };
  return async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest) => {
    const db = await open();
    if (!db) return undefined;
    return new Promise<T | undefined>((resolve) => {
      const t = db.transaction(store, mode);
      const r = fn(t.objectStore(store));
      const done = (value: T | undefined) => (db.close(), resolve(value));
      t.oncomplete = () => done(r.result as T);
      t.onerror = t.onabort = () => done(undefined);
    });
  };
}
