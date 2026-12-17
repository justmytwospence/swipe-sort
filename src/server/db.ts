// Imported by scripts too, so no `server-only` marker here; never import from client code.
import pg from "pg";

export type Row = Record<string, unknown>;

/** Minimal query surface shared by node-postgres (production) and PGlite (tests). */
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Database extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  end?(): Promise<void>;
}

class PgDatabase implements Database {
  constructor(private pool: pg.Pool) {}
  async query<T extends Row = Row>(sql: string, params: unknown[] = []) {
    const r = await this.pool.query(sql, params as unknown[]);
    return { rows: r.rows as T[] };
  }
  async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const tx: Queryable = {
        query: async <R extends Row = Row>(sql: string, params: unknown[] = []) => ({ rows: (await client.query(sql, params as unknown[])).rows as R[] }),
      };
      const out = await fn(tx);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
  end() {
    return this.pool.end();
  }
}

// bigint -> number (ids fit comfortably below 2^53), numeric -> number.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

const g = globalThis as unknown as { __bookswipeDb?: Database };

export function setDatabase(db: Database | undefined) {
  g.__bookswipeDb = db;
}

export function db(): Database {
  if (!g.__bookswipeDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    g.__bookswipeDb = new PgDatabase(new pg.Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX) || 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 }));
  }
  return g.__bookswipeDb;
}

export function pgDatabase(connectionString: string, max = 1): Database {
  return new PgDatabase(new pg.Pool({ connectionString, max }));
}
