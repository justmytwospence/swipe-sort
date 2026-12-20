// Swipe gesture recognizer for the comparison surface: commits once, on release, past a threshold.

export const SWIPE_COMMIT = 0.22;

export type SwipeHandlers = {
  onMove: (dx: number, progress: number) => void;
  onCommit: (side: "left" | "right") => void;
  onCancel: () => void;
};

/**
 * Attach to an element. Horizontal intent (≥10px, mostly horizontal) captures the pointer; vertical
 * intent, a second pointer, pointercancel or `cancel()` abort. Returns a disposer and a cancel hook.
 */
export function attachSwipe(el: HTMLElement, h: SwipeHandlers): { dispose: () => void; abort: () => void; cancel: () => boolean; consumedClick: () => boolean } {
  let id: number | null = null;
  let x0 = 0, y0 = 0, dx = 0;
  let horizontal = false;
  let suppressUntil = 0;
  let pointers = 0;

  const reset = () => {
    id = null;
    horizontal = false;
    dx = 0;
  };
  const down = (e: PointerEvent) => {
    pointers++;
    if (pointers > 1) {
      if (horizontal) h.onCancel();
      reset();
      return;
    }
    if (e.button > 0) return;
    if ((e.target as HTMLElement).closest("[data-no-swipe]")) return;
    id = e.pointerId;
    x0 = e.clientX;
    y0 = e.clientY;
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const ddx = e.clientX - x0, ddy = e.clientY - y0;
    if (!horizontal) {
      if (Math.abs(ddy) > 10 && Math.abs(ddy) > Math.abs(ddx)) return reset();
      if (Math.abs(ddx) < 10) return;
      horizontal = true;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* element may be gone */
      }
    }
    dx = ddx;
    h.onMove(dx, Math.min(1, Math.abs(dx) / (el.clientWidth * SWIPE_COMMIT)));
  };
  const up = (e: PointerEvent) => {
    pointers = Math.max(0, pointers - 1);
    if (e.pointerId !== id) return;
    const was = horizontal, d = dx, w = el.clientWidth;
    reset();
    if (!was) return;
    suppressUntil = performance.now() + 400;
    if (Math.abs(d) > w * SWIPE_COMMIT) h.onCommit(d < 0 ? "left" : "right");
    else h.onCancel();
  };
  const cancelEv = (e: PointerEvent) => {
    pointers = Math.max(0, pointers - 1);
    if (e.pointerId !== id) return;
    const was = horizontal;
    reset();
    if (was) h.onCancel();
  };
  el.addEventListener("pointerdown", down);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancelEv);
  return {
    dispose: () => {
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancelEv);
    },
    /** Drop the gesture in progress, armed or not (a long press opened a menu over it). */
    abort: () => {
      const was = horizontal;
      reset();
      if (!was) return;
      suppressUntil = performance.now() + 400;
      h.onCancel();
    },
    cancel: () => {
      if (!horizontal) return false;
      reset();
      suppressUntil = performance.now() + 400;
      h.onCancel();
      return true;
    },
    consumedClick: () => performance.now() < suppressUntil,
  };
}
