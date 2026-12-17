"use client";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// ------------------------------------------------------------------ Dialog

export function Dialog({ open, onClose, label, children, wide }: { open: boolean; onClose: () => void; label: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>("[autofocus], input, select, textarea, button:not([disabled])");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector(".menu")) return; // the open menu closes first
        e.stopPropagation();
        close.current();
      }
      if (e.key === "Tab" && el) {
        const items = [...el.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex='-1'])")];
        if (!items.length) return;
        const [a, b] = [items[0], items[items.length - 1]];
        if (e.shiftKey && document.activeElement === a) (e.preventDefault(), b.focus());
        else if (!e.shiftKey && document.activeElement === b) (e.preventDefault(), a.focus());
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [open]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`dialog ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ Menu

export type MenuItem = { label: string; hint?: string; onSelect: () => void; danger?: boolean; disabled?: boolean } | "sep";

const EDGE = 8;

/**
 * A menu button. The menu renders in a body portal with fixed positioning, so no scroll container
 * clips it; it flips above the trigger when there is more room there and scrolls when it is taller
 * than the space available.
 */
export function Menu({ trigger, items, align = "left" }: { trigger: (p: { onClick: () => void; "aria-expanded": boolean; "aria-haspopup": "menu" }) => ReactNode; items: MenuItem[]; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const triggerEl = () => wrap.current?.querySelector<HTMLElement>("button, a, [tabindex]") ?? null;
  const enabled = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>("button[role=menuitem]:not(:disabled)") ?? [])];

  const place = useCallback(() => {
    const t = wrap.current?.getBoundingClientRect();
    const m = menu.current;
    if (!t || !m) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const natural = m.scrollHeight;
    const below = vh - t.bottom - 4 - EDGE, above = t.top - 4 - EDGE;
    const up = natural > below && above > below;
    const maxHeight = Math.max(120, up ? above : below);
    const h = Math.min(natural, maxHeight);
    const w = m.offsetWidth;
    let left = align === "right" ? t.right - w : t.left;
    left = Math.max(EDGE, Math.min(left, vw - w - EDGE));
    setPos({ top: up ? t.top - 4 - h : t.bottom + 4, left, maxHeight });
  }, [align]);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setPos(null);
    if (refocus) triggerEl()?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    enabled()[0]?.focus({ preventScroll: true });
    const onDown = (e: MouseEvent | TouchEvent) => {
      const n = e.target as Node;
      if (!wrap.current?.contains(n) && !menu.current?.contains(n)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        close(true);
        return;
      }
      if (e.key === "Tab") {
        close(false);
        return;
      }
      const list = enabled();
      if (!list.length) return;
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      let next: number | null = null;
      if (e.key === "ArrowDown") next = i < 0 ? 0 : (i + 1) % list.length;
      else if (e.key === "ArrowUp") next = i < 0 ? list.length - 1 : (i - 1 + list.length) % list.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = list.length - 1;
      if (next != null) {
        e.preventDefault();
        e.stopPropagation();
        list[next].focus();
      }
    };
    const onMove = (e: Event) => {
      if (menu.current && e.target instanceof Node && menu.current.contains(e.target)) return;
      place();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, place, close]);

  return (
    <span ref={wrap} style={{ display: "inline-flex" }}>
      {trigger({ onClick: () => (open ? close(false) : setOpen(true)), "aria-expanded": open, "aria-haspopup": "menu" })}
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div ref={menu} className="menu" role="menu" style={pos ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight } : { top: 0, left: 0, visibility: "hidden" }}>
            {items.map((it, i) => {
              if (it === "sep") return <hr key={i} />;
              return (
                <button
                  key={i}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={it.disabled}
                  className={it.danger ? "danger" : undefined}
                  onMouseEnter={(e) => !it.disabled && e.currentTarget.focus({ preventScroll: true })}
                  onClick={() => {
                    close(true);
                    it.onSelect();
                  }}
                >
                  {it.label}
                  {it.hint && <span className="hint">{it.hint}</span>}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </span>
  );
}

// ------------------------------------------------------------------ Toast

type Toast = { id: number; text: string; action?: { label: string; run: () => void } };
const ToastCtx = createContext<(text: string, action?: Toast["action"]) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const show = useCallback((text: string, action?: Toast["action"]) => setToast({ id: Date.now(), text, action }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.action ? 5000 : 2600);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast && (
        <div className="toast" role="status" aria-live="polite" key={toast.id}>
          {toast.text}
          {toast.action && (
            <button
              onClick={() => {
                toast.action!.run();
                setToast(null);
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

// ------------------------------------------------------------------ helpers

export function useMedia(query: string): boolean {
  const [m, setM] = useState(false);
  useLayoutEffect(() => {
    const mq = window.matchMedia(query);
    setM(mq.matches);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return m;
}

/** Ignore shortcuts while typing, with modifiers (except Shift), or when repeating. */
export function shortcutAllowed(e: KeyboardEvent, allowRepeat = false): boolean {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.repeat && !allowRepeat) return false;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
  if (document.querySelector(".scrim, .menu")) return false;
  return true;
}
