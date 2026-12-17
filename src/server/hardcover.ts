import "server-only";
import { getConfig, USER_AGENT } from "./config";

export class ProviderError extends Error {
  constructor(public kind: "rate_limited" | "unauthorized" | "transient" | "invalid", message: string, public retryAfter?: number) {
    super(message);
  }
}

function retryAfterSeconds(res: Response): number {
  const ra = res.headers.get("retry-after");
  if (ra) {
    const n = Number(ra);
    if (Number.isFinite(n)) return Math.max(1, n);
    const t = Date.parse(ra);
    if (Number.isFinite(t)) return Math.max(1, (t - Date.now()) / 1000);
  }
  const reset = Number(res.headers.get("x-ratelimit-reset") ?? res.headers.get("ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return reset > 1e9 ? Math.max(1, reset - Date.now() / 1000) : reset;
  return 30;
}

/** Server-only GraphQL call on behalf of a reader. Never retries; callers decide. */
export async function graphql<T>(token: string, document: string, variables: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(getConfig().provider.graphql, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": USER_AGENT, Accept: "application/json" },
      body: JSON.stringify({ query: document, variables }),
      signal: AbortSignal.timeout(25_000),
      cache: "no-store",
    });
  } catch {
    throw new ProviderError("transient", "Hardcover did not respond");
  }
  if (res.status === 429) throw new ProviderError("rate_limited", "Hardcover is rate limiting requests", retryAfterSeconds(res));
  if (res.status === 401 || res.status === 403) throw new ProviderError("unauthorized", "Hardcover rejected the access token");
  if (res.status >= 500) throw new ProviderError("transient", `Hardcover returned ${res.status}`);
  let payload: { data?: T; errors?: { message?: string; extensions?: { code?: string } }[]; error?: string };
  try {
    payload = await res.json();
  } catch {
    throw new ProviderError("transient", "Hardcover returned an unreadable response");
  }
  if (!res.ok) {
    if (payload?.error === "insufficient_scope") throw new ProviderError("unauthorized", "Missing permission on Hardcover");
    throw new ProviderError("invalid", `Hardcover returned ${res.status}`);
  }
  if (payload.errors?.length) {
    const code = payload.errors[0]?.extensions?.code ?? "";
    if (/jwt|access-denied|invalid-jwt/i.test(code)) throw new ProviderError("unauthorized", "Hardcover rejected the access token");
    throw new ProviderError("invalid", "Hardcover reported a query error");
  }
  if (payload.data == null) throw new ProviderError("invalid", "Hardcover returned no data");
  return payload.data;
}

export const ME_QUERY = `query Me { me { id username } }`;

export const BOOKS_QUERY = `query Library($uid: Int!, $cursor: Int!) {
  user_books(where: {user_id: {_eq: $uid}, id: {_gt: $cursor}}, order_by: {id: asc}, limit: 100) {
    id status_id rating date_added first_read_date last_read_date read_count privacy_setting_id
    book {
      id title slug pages release_year book_category_id cached_contributors cached_tags
      image { url color width height }
      book_series { position featured series { id name } }
    }
  }
}`;

export const LISTS_QUERY = `query Lists($uid: Int!, $cursor: Int!) {
  lists(where: {user_id: {_eq: $uid}, id: {_gt: $cursor}}, order_by: {id: asc}, limit: 100) { id name books_count }
}`;

export const LIST_BOOKS_QUERY = `query ListBooks($ids: [Int!]!, $cursor: Int!) {
  list_books(where: {list_id: {_in: $ids}, id: {_gt: $cursor}}, order_by: {id: asc}, limit: 1000) { id list_id book_id }
}`;

export type Me = { id: number; username: string };

export function parseMe(data: unknown): Me {
  const me = (data as { me?: unknown })?.me;
  const m = (Array.isArray(me) ? me[0] : me) as { id?: unknown; username?: unknown } | undefined;
  const id = typeof m?.id === "number" ? m.id : Number(m?.id);
  if (!Number.isInteger(id) || id <= 0) throw new ProviderError("invalid", "Hardcover did not return your profile");
  return { id, username: typeof m?.username === "string" ? m.username : `reader${id}` };
}
