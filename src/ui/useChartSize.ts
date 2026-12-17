"use client";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export type ChartSize = { width: number; height: number };

/**
 * The actual space an element has, kept current with a ResizeObserver: the pane resizing, the
 * inspector opening and toolbars wrapping all change what a chart may draw into.
 */
export function useChartSize<T extends HTMLElement = HTMLDivElement>(): [RefObject<T | null>, ChartSize] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState<ChartSize>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = (width: number, height: number) => {
      const w = Math.max(0, Math.floor(width));
      const h = Math.max(0, Math.floor(height));
      setSize((s) => (s.width === w && s.height === h ? s : { width: w, height: h }));
    };
    set(el.clientWidth, el.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[entries.length - 1]?.contentRect;
      if (r) set(r.width, r.height);
      else set(el.clientWidth, el.clientHeight);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}
