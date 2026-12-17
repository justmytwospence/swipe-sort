import type { Me } from "@/client/library";

export function automaticName(me: Me): string | null {
  for (const provider of ["hardcover", "trakt"] as const) {
    const connection = me.connections[provider];
    if (connection.state !== "connected" && connection.state !== "reconnect") continue;
    const name = connection.username?.trim();
    if (name) return name;
  }
  return null;
}

export function accountName(me: Me): string | null {
  return me.account.displayName?.trim() || automaticName(me);
}
