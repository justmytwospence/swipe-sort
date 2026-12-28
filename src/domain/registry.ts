// Types and lookups derived from `registry-data.ts`.

import { sources, units, type SourceSpec, type UnitSpec } from "./registry-data";

export type Unit = keyof typeof units;
export type SourceId = keyof typeof sources;

type SourceWith<A extends SourceSpec["auth"]> = { [K in SourceId]: (typeof sources)[K]["auth"] extends A ? K : never }[SourceId];
/** Sources that sign people in: the only ones sign-in methods, re-authentication and automatic names look at. */
export type ProviderId = SourceWith<"oauth">;
/** Sources an account connects to, each with a row on Account. */
export type ConnectionId = SourceWith<"oauth" | "username">;

// The annotations check that every parent and every source's unit is a declared unit.
const unitSpecs: Record<Unit, UnitSpec & { parent?: Unit }> = units;
const sourceSpecs: Record<SourceId, SourceSpec & { units: readonly Unit[] }> = sources;

const keys = <K extends string>(o: Record<K, unknown>) => Object.keys(o) as [K, ...K[]];
const open = (process.env.SWIPESORT_SOURCES ?? "").split(",");
/** The sources there are, and their units. One that is gated and not open (`gates.ts`) is in neither. */
export const SOURCE_IDS = keys(sources).filter((id) => !sourceSpecs[id].gated || open.includes(id)) as [SourceId, ...SourceId[]];
export const UNITS = keys(units).filter((u) => SOURCE_IDS.some((id) => sourceSpecs[id].units.includes(u))) as [Unit, ...Unit[]];
export const PROVIDER_IDS = SOURCE_IDS.filter((id): id is ProviderId => sourceSpecs[id].auth === "oauth");
export const isConnection = (id: SourceId): id is ConnectionId => sourceSpecs[id].auth !== "file";
export const CONNECTION_IDS = SOURCE_IDS.filter(isConnection);

/** A unit's declaration; an unknown or absent unit reads as book, like a pile saved without one. */
export const unitSpec = (unit: Unit | null | undefined) => unitSpecs[unit ?? "book"] ?? unitSpecs.book;
export const sourceSpec = (id: SourceId) => sourceSpecs[id];

/** The source a unit's items come from. */
export const sourceOf = (unit: Unit): SourceId => SOURCE_IDS.find((id) => sourceSpecs[id].units.includes(unit)) ?? "hardcover";
/** A page of the source: `home`, `user`, or a unit's own page. Null when it has none. */
export function sourceLink(id: SourceId, page: string, values: Record<string, string> = {}): string | null {
  const link = sourceSpecs[id].links?.[page];
  return link ? link.replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent(values[k] ?? "").replace(/%20/g, "+")) : null;
}
export const isFileUnit = (unit: Unit) => sourceSpecs[sourceOf(unit)].auth === "file";
export const isProvider = (id: string | null | undefined): id is ProviderId => (PROVIDER_IDS as string[]).includes(id ?? "");

/** A Library tab and New pile type: one unit, or several with a second picker (TV: shows, seasons, episodes). */
export type Collection = (typeof units)[Unit]["collection"]["id"];
export const collectionOf = (unit: Unit): Collection => unitSpec(unit).collection.id as Collection;
export const collectionUnits = (c: Collection) => UNITS.filter((u) => collectionOf(u) === c);
export const collectionLabel = (c: Collection) => unitSpec(collectionUnits(c)[0]).collection.label;
export const collectionsOf = (id: SourceId) => [...new Set(sourceSpecs[id].units.map(collectionOf))];
