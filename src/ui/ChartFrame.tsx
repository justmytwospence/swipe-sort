"use client";
// The frame every chart sits in: its actions, its controls and focus mode. Controls sit beside the
// chart from expanded and under it below; in a landscape phone they move into a sheet so the chart
// gets the room.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Maximize2, SlidersHorizontal, Table2, X } from "lucide-react";
import { useHeightCompact, useSizeClass } from "./adaptive";
import { Dialog, useScrollLock } from "./primitives";

/** What the page around a chart needs from its frame: whether something modal is up, and a way out of focus mode. */
export const ChartContext = createContext<{ setModal: (modal: boolean) => void; leaveFocus: RefObject<(() => void) | null> }>({
  setModal: () => {},
  leaveFocus: { current: null },
});

/** Content that may need to close the sheet or dialog it is shown in. */
type Part = (close: () => void) => ReactNode;

const FOCUSABLE = "a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex='-1'])";
const inline = () => {};

export function ChartFrame({ title, children, table, controls }: { title: string; children: ReactNode; table?: Part; controls?: Part }) {
  const { setModal, leaveFocus } = useContext(ChartContext);
  const low = useHeightCompact();
  const size = useSizeClass();
  const layout = low ? "low" : size === "expanded" || size === "large" ? "side" : "under";
  const [focused, setFocused] = useState(false);
  const [sheet, setSheet] = useState<"table" | "details" | null>(null);
  const close = () => setSheet(null);
  const details = low && sheet === "details";
  const modal = focused || details || sheet === "table";
  useScrollLock(focused);

  useEffect(() => {
    setModal(modal);
    return () => setModal(false);
  }, [modal, setModal]);
  useEffect(() => {
    leaveFocus.current = () => setFocused(false);
    return () => void (leaveFocus.current = null);
  }, [leaveFocus]);
  // Turned upright, the controls are back on the page.
  useEffect(() => {
    if (!low) setSheet((s) => (s === "details" ? null : s));
  }, [low]);

  // The chart moves to <body> to fill the window: the panes are size containers, which can trap a
  // fixed element. Moving one node, rather than rendering elsewhere, keeps the chart's state.
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.className = "cf-host";
    return el;
  });
  const slot = useRef<HTMLDivElement | null>(null);
  // A ref, so the host is in the page before the chart's own layout effects measure it.
  const attach = useCallback(
    (el: HTMLDivElement | null) => {
      slot.current = el;
      el?.appendChild(host);
    },
    [host],
  );
  const toggle = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useLayoutEffect(() => {
    const parent = focused ? document.body : slot.current;
    if (host.parentNode !== parent) parent?.appendChild(host);
    if (focused !== was.current) toggle.current?.focus();
    was.current = focused;
  }, [focused, host]);
  useLayoutEffect(() => () => host.remove(), [host]);

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focused) return;
    // On window, so an open tooltip (document) and any dialog or menu take Escape first.
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelectorAll(".scrim, .menu").length > 1) return;
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        setFocused(false);
      }
      if (e.key === "Tab" && box.current) {
        const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
        const [a, b] = [items[0], items[items.length - 1]];
        const at = document.activeElement;
        if (!box.current.contains(at) || at === (e.shiftKey ? a : b)) (e.preventDefault(), (e.shiftKey ? b : a)?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused]);

  // Icons alone in a landscape phone, where the actions stand in a column beside the chart.
  const action = (label: string, icon: ReactNode) => ({ className: `btn small quiet ${low ? "icon" : ""}`, "aria-label": label, title: label, children: low ? icon : <>{icon} {label}</> });

  return (
    <>
      <div className="cf-slot" ref={attach} />
      {createPortal(
        // `scrim` while focused: page shortcuts and Escape handlers treat it as the modal it is.
        <div ref={box} className={focused ? "cf scrim" : "cf"} data-layout={layout} role={focused ? "dialog" : undefined} aria-modal={focused || undefined} aria-label={focused ? title : undefined}>
          <div className="cf-main">
            <div className="cf-actions">
              {focused && !low ? <span className="cf-title">{title}</span> : null}
              {low && controls ? <button {...action("Details", <SlidersHorizontal size={16} />)} onClick={() => setSheet("details")} aria-haspopup="dialog" /> : null}
              {table ? <button {...action("Show as table", <Table2 size={16} />)} onClick={() => setSheet("table")} aria-haspopup="dialog" /> : null}
              <button ref={toggle} {...(focused ? action("Close", <X size={16} />) : action("Focus chart", <Maximize2 size={16} />))} onClick={() => setFocused((f) => !f)} />
            </div>
            <div className="cf-chart">{children}</div>
          </div>
          {controls && !low ? (
            <aside className="cf-controls" aria-label="Chart controls">
              {controls(inline)}
            </aside>
          ) : null}
          {controls ? (
            <Dialog open={details} onClose={close} label={`${title} details`}>
              <h2>{title}</h2>
              <div className="ins-sheet">{details ? controls(close) : null}</div>
              <div className="dialog-actions">
                <button className="btn" onClick={close}>
                  Close
                </button>
              </div>
            </Dialog>
          ) : null}
          {table ? (
            <Dialog open={sheet === "table"} onClose={close} label={`${title} table`} wide>
              <h2>{title}</h2>
              {sheet === "table" ? table(close) : null}
              <div className="dialog-actions">
                <button className="btn" onClick={close}>
                  Close
                </button>
              </div>
            </Dialog>
          ) : null}
        </div>,
        host,
      )}
    </>
  );
}
