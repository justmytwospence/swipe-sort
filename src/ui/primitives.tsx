"use client";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useHeightCompact, useInput, useSizeClass } from "./adaptive";
import { isDragActive } from "./dragState";

// ------------------------------------------------------------------ scroll lock

let locks = 0;
let restore: (() => void) | null = null;

/**
 * Keeps the page behind a modal surface from scrolling while it is open. Counted, so a menu opened
 * over a dialog does not unlock the page when it closes. The scrollbar's width is kept as padding so
 * nothing shifts sideways on desktop.
 */
export function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (locks++ === 0) {
      const body = document.body;
      const { overflow, paddingRight } = body.style;
      const bar = window.innerWidth - document.documentElement.clientWidth;
      body.style.overflow = "hidden";
      if (bar > 0) body.style.paddingRight = `${bar + (parseFloat(getComputedStyle(body).paddingRight) || 0)}px`;
      restore = () => {
        body.style.overflow = overflow;
        body.style.paddingRight = paddingRight;
      };
    }
    return () => {
      if (--locks === 0) {
        restore?.();
        restore = null;
      }
    };
  }, [active]);
}

// ------------------------------------------------------------------ sheet gestures

export type Detent = "medium" | "large";

/** Pixels of downward drag that dismisses a sheet (or lowers it from large to medium). */
const DISMISS_PX = 96;
const FLICK_PX_PER_MS = 0.6;
const FLICK_MIN_PX = 40;

/**
 * Pointer handlers for a sheet's grabber: drag it down to dismiss, or (with detents) up to open it
 * fully and down to lower it. The sheet follows the finger; it springs back when the drag is too
 * short. Handlers only act when `enabled`, so the same dialog is inert as a centred window.
 */
function useSheetDrag(ref: RefObject<HTMLElement | null>, o: { enabled: boolean; onDismiss: () => void; detent?: Detent; onDetent?: (d: Detent) => void }) {
  const from = useRef<{ y: number; t: number } | null>(null);
  const move = (dy: number, animate: boolean) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = animate ? "transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1)" : "none";
    el.style.transform = dy ? `translateY(${dy}px)` : "";
  };
  if (!o.enabled) return {};
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      from.current = { y: e.clientY, t: performance.now() };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent) => {
      if (from.current) move(Math.max(0, e.clientY - from.current.y), false);
    },
    onPointerUp: (e: ReactPointerEvent) => {
      const f = from.current;
      from.current = null;
      if (!f) return;
      const dy = e.clientY - f.y;
      const fast = dy / Math.max(1, performance.now() - f.t) > FLICK_PX_PER_MS && dy > FLICK_MIN_PX;
      move(0, true);
      if (dy > DISMISS_PX || fast) {
        if (o.detent === "large" && o.onDetent) o.onDetent("medium");
        else o.onDismiss();
      } else if (dy < -48 && o.detent === "medium") o.onDetent?.("large");
    },
    onPointerCancel: () => {
      from.current = null;
      move(0, true);
    },
  };
}

// ------------------------------------------------------------------ Dialog

/**
 * A modal window. Centred on medium and wider; a bottom sheet on compact, with a grabber to drag it
 * down to dismiss. Escape and the scrim close it, Tab stays inside, focus returns to the opener, and
 * the page behind does not scroll. `detent` and `onDetent` are for `Sheet`.
 */
export function Dialog({
  open,
  onClose,
  label,
  children,
  wide,
  className,
  scrim,
  detent,
  onDetent,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  /** Extra class on the scrim, for placement variants. */
  scrim?: string;
  detent?: Detent;
  onDetent?: (d: Detent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const bottom = useSizeClass() === "compact";
  useScrollLock(open);
  const drag = useSheetDrag(ref, { enabled: bottom, onDismiss: onClose, detent, onDetent });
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
    <div className={`scrim ${scrim ?? ""}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`dialog ${wide ? "wide" : ""} ${className ?? ""}`} role="dialog" aria-modal="true" aria-label={label} data-sheet={bottom ? "" : undefined} data-detent={bottom ? detent : undefined}>
        {bottom && <div className="grabber" aria-hidden {...drag} />}
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ Sheet

/**
 * A panel for a task beside the page. On compact it is a bottom sheet with two detents: `medium`
 * (up to 60% of the screen) and `large` (nearly all of it); drag the grabber up or down to change
 * detent, or down from medium to dismiss. On medium windows it is a centred dialog; from expanded
 * it is a side panel when `placement="side"`, else still a centred dialog (the default).
 */
export function Sheet({
  open,
  onClose,
  label,
  children,
  detent: initial = "medium",
  placement = "center",
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  detent?: Detent;
  placement?: "side" | "center";
}) {
  const size = useSizeClass();
  const [detent, setDetent] = useState<Detent>(initial);
  useEffect(() => {
    if (open) setDetent(initial);
  }, [open, initial]);
  // Beside the page only where there is room for both: from expanded. Medium centres it.
  const side = placement === "side" && (size === "expanded" || size === "large");
  return (
    <Dialog open={open} onClose={onClose} label={label} className={`sheet ${side ? "sheet-side" : ""}`} scrim={side ? "scrim-side" : undefined} detent={detent} onDetent={setDetent}>
      {children}
    </Dialog>
  );
}

// ------------------------------------------------------------------ PageHeader

/**
 * A page's title row: the heading, an optional count line, and the page's actions. Under
 * `[data-platform="ios"]` the title is a large title that collapses as the page scrolls (CSS only,
 * where scroll-driven animations exist); everywhere else it is the standard header.
 */
export function PageHeader({ title, count, actions, className }: { title: ReactNode; count?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={`page-head large-title ${className ?? ""}`}>
      <div>
        <h1>{title}</h1>
        {count != null && <p className="count num">{count}</p>}
      </div>
      {actions}
    </header>
  );
}

// ------------------------------------------------------------------ Menu

export type MenuItem = { label: string; hint?: string; onSelect: () => void; danger?: boolean; disabled?: boolean } | "sep";

const EDGE = 8;

type Anchor = { top: number; bottom: number; left: number; right: number };

/**
 * The open menu. A popover next to its anchor (rendered in a body portal with fixed positioning, so
 * no scroll container clips it; it flips above the anchor when there is more room there and scrolls
 * when it is taller than the space available), or, on compact (or a phone on its side) with a coarse
 * pointer, an action sheet at the bottom of the screen with a Cancel button. Same items and keyboard
 * behaviour either way.
 * Mounted only while open.
 */
function MenuSurface({ items, anchor, align, onClose, ignore }: { items: MenuItem[]; anchor: () => Anchor | null; align: "left" | "right"; onClose: (refocus: boolean) => void; ignore?: RefObject<Element | null> }) {
  const size = useSizeClass();
  const { coarse } = useInput();
  const short = useHeightCompact();
  const sheet = coarse && (size === "compact" || short);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const enabled = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>("button[role=menuitem]:not(:disabled)") ?? [])];
  useScrollLock(sheet);

  const place = useCallback(() => {
    const t = anchor();
    const m = menu.current;
    if (sheet || !t || !m) return;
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
  }, [anchor, align, sheet]);

  useLayoutEffect(() => {
    place();
  }, [place]);

  useEffect(() => {
    enabled()[0]?.focus({ preventScroll: true });
    const onDown = (e: MouseEvent | TouchEvent) => {
      const n = e.target as Node;
      if (!panel.current?.contains(n) && !ignore?.current?.contains(n)) onClose(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        onClose(true);
        return;
      }
      if (e.key === "Tab") {
        onClose(false);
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
    // An action sheet closes from its own scrim (below), not from a touch that would fall through.
    if (!sheet) {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("touchstart", onDown);
    }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, place, onClose]);

  const list = (
    <div ref={menu} className="menu" role="menu" style={sheet ? undefined : pos ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight } : { top: 0, left: 0, visibility: "hidden" }}>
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
              onClose(true);
              it.onSelect();
            }}
          >
            {it.label}
            {it.hint && <span className="hint">{it.hint}</span>}
          </button>
        );
      })}
    </div>
  );
  if (typeof document === "undefined") return null;
  return createPortal(
    sheet ? (
      <div className="scrim scrim-sheet" onClick={(e) => e.target === e.currentTarget && onClose(false)}>
        <div ref={panel} className="action-sheet">
          {list}
          <button type="button" className="action-sheet-cancel" onClick={() => onClose(true)}>
            Cancel
          </button>
        </div>
      </div>
    ) : (
      <div ref={panel} className="menu-pop">
        {list}
      </div>
    ),
    document.body,
  );
}

/** A menu button: the trigger you render, and the menu it opens. */
export function Menu({ trigger, items, align = "left" }: { trigger: (p: { onClick: () => void; "aria-expanded": boolean; "aria-haspopup": "menu" }) => ReactNode; items: MenuItem[]; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const triggerEl = () => wrap.current?.querySelector<HTMLElement>("button, a, [tabindex]") ?? null;
  const anchor = useCallback(() => wrap.current?.getBoundingClientRect() ?? null, []);
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerEl()?.focus();
  }, []);
  return (
    <span ref={wrap} style={{ display: "inline-flex" }}>
      {trigger({ onClick: () => (open ? close(false) : setOpen(true)), "aria-expanded": open, "aria-haspopup": "menu" })}
      {open && <MenuSurface items={items} anchor={anchor} align={align} onClose={close} ignore={wrap} />}
    </span>
  );
}

// ------------------------------------------------------------------ item menus

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 8;
/** How long after a long press lifts a click still counts as the lift's own. */
const SWALLOW_MS = 600;

export type ItemMenuHandlers = {
  onContextMenu: (e: React.MouseEvent<HTMLElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onTouchEnd: (e: React.TouchEvent<HTMLElement>) => void;
  onClickCapture: (e: React.MouseEvent<HTMLElement>) => void;
};

/**
 * A menu for the items of a list (a row, a tile), with no button of its own: right-click, the
 * context-menu key or Shift+F10, and, with `longPress`, a long press on touch. Bind the handlers to
 * the item with `bind(key)` and render `element` once. On compact touch it is an action sheet, like
 * every menu. This is how a list offers the non-drag way to move an item ("Move to…").
 *
 * `longPress: "release"` is for items a finger can also drag. A touch drag starts sooner than a long
 * press, so the menu opens when a held finger lifts without having moved. `bind` can override the
 * option for one kind of item.
 */
export function useItemMenu<K>(build: (key: K) => MenuItem[], opts: { longPress?: boolean | "release"; onOpen?: () => void } = {}) {
  const [at, setAt] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** `lift` is set once a "release" press has been held long enough. */
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; lift?: () => void } | null>(null);
  const finger = useRef(false);
  // The lift opened the menu: its touchend must not go on to click whatever is now under the finger.
  const opened = useRef(false);
  // After a long press the finger's lift can still click the item: swallow that one click. It is
  // forgotten at the next pointerdown, or a moment after the lift if no click came (a cancelled touch).
  const swallow = useRef(false);
  const swallowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = () => {
    if (swallowTimer.current) clearTimeout(swallowTimer.current);
    swallowTimer.current = null;
  };
  const lifted = () => {
    stop();
    if (!swallow.current) return;
    settle();
    swallowTimer.current = setTimeout(() => (swallow.current = false), SWALLOW_MS);
  };
  const buildRef = useRef(build);
  buildRef.current = build;
  const stop = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(
    () => () => {
      if (press.current) clearTimeout(press.current.timer);
      if (swallowTimer.current) clearTimeout(swallowTimer.current);
    },
    [],
  );
  const onOpenRef = useRef(opts.onOpen);
  onOpenRef.current = opts.onOpen;
  const openAt = (key: K, x: number, y: number, el: HTMLElement) => {
    onOpenRef.current?.();
    opener.current = el;
    setAt({ x, y, items: buildRef.current(key) });
  };
  const bind = (key: K, longPress = opts.longPress): ItemMenuHandlers => ({
    onContextMenu: (e) => {
      e.preventDefault();
      // Android raises this during a long press that may yet become a drag: the lift decides.
      if (longPress === "release" && (finger.current || (e.nativeEvent as PointerEvent).pointerType === "touch" || isDragActive())) return;
      openAt(key, e.clientX, e.clientY, e.currentTarget);
    },
    onKeyDown: (e) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        openAt(key, r.left + Math.min(32, r.width / 2), r.bottom - 8, e.currentTarget);
      }
    },
    onPointerDown: (e) => {
      swallow.current = false;
      opened.current = false;
      settle();
      finger.current = e.pointerType === "touch";
      if (!longPress || !finger.current) return;
      if (press.current) return stop(); // a second finger: a pinch or a scroll, not a press
      stop();
      const [x, y, el] = [e.clientX, e.clientY, e.currentTarget];
      press.current = {
        x,
        y,
        timer: setTimeout(() => {
          const open = () => {
            swallow.current = true;
            openAt(key, x, y, el);
          };
          if (longPress === "release") {
            if (press.current) press.current.lift = open;
            return;
          }
          press.current = null;
          open();
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (e) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) stop();
    },
    onPointerUp: () => {
      const lift = press.current?.lift;
      if (lift) {
        opened.current = true;
        lift();
      }
      lifted();
    },
    onPointerCancel: lifted,
    onTouchEnd: (e) => {
      if (opened.current) e.preventDefault();
      opened.current = false;
    },
    onClickCapture: (e) => {
      if (!swallow.current) return;
      swallow.current = false;
      settle();
      e.preventDefault();
      e.stopPropagation();
    },
  });
  const onClose = useCallback((refocus: boolean) => {
    setAt(null);
    if (refocus) opener.current?.focus?.();
  }, []);
  const anchor = useCallback(() => (at ? { top: at.y, bottom: at.y, left: at.x, right: at.x } : null), [at]);
  const element = at ? <MenuSurface items={at.items} anchor={anchor} align="left" onClose={onClose} /> : null;
  return { bind, element };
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

/** Ignore shortcuts while typing, with modifiers (except Shift), or when repeating. */
export function shortcutAllowed(e: KeyboardEvent, allowRepeat = false): boolean {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.repeat && !allowRepeat) return false;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
  if (document.querySelector(".scrim, .menu")) return false;
  return true;
}
