import "server-only";
import { cookies } from "next/headers";
import { accountForSession, type Account } from "./auth";
import { getConfig } from "./config";

/** The signed-in reader for a server component, or null (also when the app isn't configured yet). */
export async function pageAccount(): Promise<Account | null> {
  try {
    const name = getConfig().secureCookies ? "__Host-bs_session" : "bs_session";
    const jar = await cookies();
    return await accountForSession(jar.get(name)?.value);
  } catch {
    return null;
  }
}
