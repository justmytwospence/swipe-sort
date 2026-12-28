"use client";
import { useMe } from "@/client/library";
import { isConnection, sourceOf, sourceSpec } from "@/domain/registry";
import type { Unit } from "@/domain/types";
import { Attribution } from "./Attribution";

/** The credit for the units on a page. Only sources whose links must be wherever their data is have one. */
export function UnitCredit({ units }: { units: readonly (Unit | null | undefined)[] }) {
  const me = useMe();
  const ids = [...new Set(units.map((u) => sourceOf(u ?? "book")))].filter((id) => sourceSpec(id).links);
  return ids.map((id) => (
    <p key={id} className="credit faint">
      <Attribution source={id} username={isConnection(id) ? me?.connections[id]?.username : null} />
    </p>
  ));
}
