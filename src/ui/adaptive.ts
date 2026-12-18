"use client";
// Space and input, as hooks. The width classes follow Material 3 window size classes and are the
// only layout breakpoints in the codebase (docs/platforms.md): CSS repeats these numbers in its
// media queries, so change them in both places. Everything is read through `matchMedia` with
// `useSyncExternalStore`, so there is one source of truth per query and no resize listeners to
// manage. Until the client has hydrated the hooks answer compact, with no hover and a coarse
// pointer: the markup a phone needs, never the desktop's, so a phone does not flash the desktop
// layout before the real answer arrives. Where `matchMedia` is missing after hydration (old engines,
// bare test environments) size reads compact and input reads fine with no hover.
import { useSyncExternalStore } from "react";

/** Lower bounds, in CSS pixels: compact is below 600, medium below 840, expanded below 1200, then large. */
export const SIZE = { compact: 600, medium: 840, expanded: 1200 } as const;
/** Below this height the window is a phone on its side: compact chrome, wide content. */
export const HEIGHT_COMPACT = 480;

export type SizeClass = "compact" | "medium" | "expanded" | "large";

const QUERY = {
  medium: `(min-width: ${SIZE.compact}px)`,
  expanded: `(min-width: ${SIZE.medium}px)`,
  large: `(min-width: ${SIZE.expanded}px)`,
  heightCompact: `(max-height: ${HEIGHT_COMPACT - 1}px)`,
  coarse: "(pointer: coarse)",
  hover: "(hover: hover)",
} as const;

function match(query: string): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
}

/** Subscribes to every query at once; `onChange` fires when any of them flips. */
function subscribeTo(queries: readonly string[]) {
  return (onChange: () => void) => {
    const lists = queries.map(match).filter((m): m is MediaQueryList => m != null);
    for (const m of lists) m.addEventListener("change", onChange);
    return () => {
      for (const m of lists) m.removeEventListener("change", onChange);
    };
  };
}

const subscribeSize = subscribeTo([QUERY.medium, QUERY.expanded, QUERY.large]);
const subscribeHeight = subscribeTo([QUERY.heightCompact]);
const subscribeInput = subscribeTo([QUERY.coarse, QUERY.hover]);

/** The size class of a viewport width, for code that has a number instead of a window. */
export function sizeClassOf(width: number): SizeClass {
  return width >= SIZE.expanded ? "large" : width >= SIZE.medium ? "expanded" : width >= SIZE.compact ? "medium" : "compact";
}

function readSize(): SizeClass {
  if (match(QUERY.large)?.matches) return "large";
  if (match(QUERY.expanded)?.matches) return "expanded";
  if (match(QUERY.medium)?.matches) return "medium";
  return "compact";
}

/** compact (< 600), medium (600–839), expanded (840–1199) or large (≥ 1200). Compact until hydrated. */
export function useSizeClass(): SizeClass {
  return useSyncExternalStore(subscribeSize, readSize, () => "compact");
}

/** A landscape phone: height below 480. It keeps compact chrome and lets content use the width. */
export function useHeightCompact(): boolean {
  return useSyncExternalStore(subscribeHeight, () => !!match(QUERY.heightCompact)?.matches, () => false);
}

/**
 * What the pointer can do: `coarse` is a finger (44px targets, long-press, action sheets) and
 * `hover` is a pointer that can rest on things (hover reveals, tooltips, shortcut hints). They are
 * independent: a touch laptop can be both. Unhydrated, a finger without hover.
 */
export function useInput(): { coarse: boolean; hover: boolean } {
  const bits = useSyncExternalStore(subscribeInput, readInput, () => 1);
  return { coarse: (bits & 1) !== 0, hover: (bits & 2) !== 0 };
}

// One number so the snapshot is stable between renders (an object would re-render forever).
function readInput(): number {
  return (match(QUERY.coarse)?.matches ? 1 : 0) | (match(QUERY.hover)?.matches ? 2 : 0);
}
