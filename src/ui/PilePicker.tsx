"use client";
// Choosing by hand: the library's covers as part of the pile editor's page. Scroll, search, and tap the
// ones that belong; each tap is a change to the draft, saved with the rest of it.

import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Search, X } from "lucide-react";
import { itemSubtitle, itemTitle, type LibraryItem } from "@/domain/media";
import type { UiCopy } from "./copy";
import { Cover } from "./Cover";
import { CoverWall } from "./Library";
import { useSizeClass } from "./adaptive";

export type PilePickerProps = {
  items: LibraryItem[];
  picked: ReadonlySet<number>;
  onToggle: (id: number) => void;
  onClear: () => void;
  error: string | null;
  /** Said above the covers when they are for something else than the pile's items. */
  note?: ReactNode;
  copy: UiCopy;
};

export function PilePicker({ items, picked, onToggle, onClear, error, note, copy }: PilePickerProps) {
  const phone = useSizeClass() === "compact";
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const all = useMemo(
    () =>
      items
        .filter((b) => !b.removed)
        .map((item) => ({ item, title: itemTitle(item), by: itemSubtitle(item)[0] ?? "", text: [itemTitle(item), ...itemSubtitle(item)].join("\n").toLowerCase() }))
        .sort((a, b) => a.title.localeCompare(b.title) || a.by.localeCompare(b.by) || a.item.id - b.item.id),
    [items],
  );
  const needle = useDeferredValue(query.trim().toLowerCase());
  const found = useMemo(() => (needle ? all.filter((r) => r.text.includes(needle)) : all), [all, needle]);
  const shown = useMemo(() => (onlyPicked ? found.filter((r) => picked.has(r.item.id)) : found), [found, onlyPicked, picked]);
  const count = useMemo(() => all.filter((r) => picked.has(r.item.id)).length, [all, picked]);

  // Among only the selected ones, the card just tapped goes away: keep the keyboard's place in the grid.
  const tapped = useRef(false);
  useEffect(() => {
    if (tapped.current && document.activeElement === document.body) root.current?.querySelector<HTMLElement>(".wall")?.focus({ preventScroll: true });
    tapped.current = false;
  }, [picked]);

  const empty = !all.length ? `Your library has no ${copy.plural} yet.` : onlyPicked && !count ? "Nothing selected yet" : "No matches";

  return (
    <section ref={root} className="ed-picker" aria-label={`Choose ${copy.plural}`}>
      <div className="ed-picker-tools">
        <label className="search">
          <Search size={16} />
          <input ref={search} className="input" aria-label={`Search ${copy.plural}`} placeholder={`Search ${copy.plural}`} value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button type="button" className="btn quiet icon" aria-label="Clear search" onClick={() => (setQuery(""), search.current?.focus())}>
              <X size={16} />
            </button>
          )}
        </label>
        <button type="button" className="ed-preset num" aria-pressed={onlyPicked} onClick={() => setOnlyPicked((v) => !v)}>
          {count.toLocaleString()} selected
        </button>
        <button type="button" className="btn quiet" disabled={!count} onClick={onClear}>
          Clear
        </button>
      </div>
      {note && <div className="ed-picker-note">{note}</div>}
      {error && (
        <p className="ed-error" role="alert">
          {error}
        </p>
      )}
      <CoverWall
        className="ed-picker-wall"
        label={onlyPicked ? `Selected ${copy.plural}` : `Your ${copy.plural}`}
        items={shown}
        itemKey={(r) => r.item.id}
        minCell={phone ? 92 : 116}
        gap={12}
        caption={44}
        pad={4}
        resetKey={`${onlyPicked}|${needle}`}
        empty={<p className="ed-picker-empty">{empty}</p>}
        renderItem={({ item, title, by }) => {
          const on = picked.has(item.id);
          return (
            <button type="button" className="ed-pick" aria-pressed={on} aria-label={by ? `${title}${copy.isBook ? " by" : ","} ${by}` : title} title={by ? `${title}, ${by}` : title} onClick={() => ((tapped.current = true), onToggle(item.id))}>
              <Cover image={item.image} title={title} author={by} width="100%" />
              <span className="ed-pick-check" aria-hidden>
                {on && <Check size={16} strokeWidth={3} />}
              </span>
              <span className="ed-pick-cap" aria-hidden>
                <b>{title}</b>
                <i>{by}</i>
              </span>
            </button>
          );
        }}
      />
    </section>
  );
}
