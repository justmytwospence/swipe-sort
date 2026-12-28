"use client";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

export class OfflineError extends Error {}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new OfflineError("You appear to be offline");
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    // The native bridge page (/native/bridge) never moves: it reports the 401 to the app instead. Nor does
    // a template's page (/t/...), which holds a ranking to sign in and save.
    if (res.status === 401 && data.error === "unauthorized" && typeof window !== "undefined" && !path.startsWith("/api/me") && !/^\/(native|t)\//.test(window.location.pathname)) {
      window.location.assign("/");
    }
    throw new ApiError(res.status, String(data.error ?? "error"), String(data.message ?? `Request failed (${res.status})`), data);
  }
  return data as T;
}

export const get = <T>(path: string) => api<T>("GET", path);
export const post = <T>(path: string, body: unknown = {}) => api<T>("POST", path, body);
export const patch = <T>(path: string, body: unknown) => api<T>("PATCH", path, body);
export const del = <T>(path: string) => api<T>("DELETE", path);
