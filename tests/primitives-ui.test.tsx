// @vitest-environment jsdom
// The shared surfaces across size classes and pointers: Dialog (centred, or a bottom sheet with a
// grabber), Sheet (detents, side panel), Menu (popover, or an action sheet on compact touch), item
// menus, and PageHeader.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog, Menu, PageHeader, Sheet, useItemMenu, type MenuItem } from "@/ui/primitives";
import { installDomPolyfills, PHONE, resetViewport, setViewport } from "./ui-support";

installDomPolyfills();
afterEach(() => {
  cleanup();
  resetViewport();
  document.body.removeAttribute("style");
});

const grabber = () => document.querySelector<HTMLElement>(".grabber");
const dialog = () => screen.getByRole("dialog");
const drag = (el: Element, from: number, to: number) => {
  fireEvent.pointerDown(el, { pointerId: 1, clientY: from });
  fireEvent.pointerMove(el, { pointerId: 1, clientY: to });
  fireEvent.pointerUp(el, { pointerId: 1, clientY: to });
};

describe("Dialog", () => {
  const ui = (onClose = vi.fn()) => (
    <Dialog open onClose={onClose} label="Details">
      <h2>Details</h2>
      <button>Inside</button>
    </Dialog>
  );

  it("is a centred window on medium and wider: no grabber, nothing to drag", () => {
    setViewport({ width: 700 });
    const onClose = vi.fn();
    render(ui(onClose));
    expect(grabber()).toBeNull();
    expect(dialog().hasAttribute("data-sheet")).toBe(false);
  });

  it("is a bottom sheet with a grabber on compact", () => {
    setViewport(PHONE);
    render(ui());
    expect(grabber()).not.toBeNull();
    expect(dialog().hasAttribute("data-sheet")).toBe(true);
  });

  it("dragging the grabber down far enough dismisses it; a short drag springs back", () => {
    setViewport(PHONE);
    const onClose = vi.fn();
    render(ui(onClose));
    drag(grabber()!, 500, 530);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog().style.transform).toBe("");
    drag(grabber()!, 500, 640);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("follows the finger while dragging", () => {
    setViewport(PHONE);
    render(ui());
    fireEvent.pointerDown(grabber()!, { pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(grabber()!, { pointerId: 1, clientY: 540 });
    expect(dialog().style.transform).toBe("translateY(40px)");
    fireEvent.pointerCancel(grabber()!, { pointerId: 1 });
    expect(dialog().style.transform).toBe("");
  });

  it("keeps Escape, the focus trap and focus return", () => {
    const onClose = vi.fn();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const view = render(ui(onClose));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Inside" }));
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Inside" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    view.rerender(<Dialog open={false} onClose={onClose} label="Details">x</Dialog>);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("locks the page behind it and unlocks it when it closes, even with two open", () => {
    expect(document.body.style.overflow).toBe("");
    const view = render(
      <>
        <Dialog open onClose={() => {}} label="One">a</Dialog>
        <Dialog open onClose={() => {}} label="Two">b</Dialog>
      </>,
    );
    expect(document.body.style.overflow).toBe("hidden");
    view.rerender(
      <>
        <Dialog open onClose={() => {}} label="One">a</Dialog>
        <Dialog open={false} onClose={() => {}} label="Two">b</Dialog>
      </>,
    );
    expect(document.body.style.overflow).toBe("hidden");
    view.unmount();
    expect(document.body.style.overflow).toBe("");
  });
});

describe("Sheet", () => {
  const ui = (placement?: "side" | "center", onClose = vi.fn()) => (
    <Sheet open onClose={onClose} label="Panel" placement={placement}>
      <p>Body</p>
    </Sheet>
  );

  it("is a bottom sheet at the medium detent on compact", () => {
    setViewport(PHONE);
    render(ui("side"));
    expect(dialog().getAttribute("data-detent")).toBe("medium");
    expect(dialog().className).not.toContain("sheet-side");
    expect(grabber()).not.toBeNull();
  });

  it("drags up to the large detent, down to medium, and down again to dismiss", () => {
    setViewport(PHONE);
    const onClose = vi.fn();
    render(ui(undefined, onClose));
    drag(grabber()!, 500, 400);
    expect(dialog().getAttribute("data-detent")).toBe("large");
    drag(grabber()!, 300, 450);
    expect(dialog().getAttribute("data-detent")).toBe("medium");
    expect(onClose).not.toHaveBeenCalled();
    drag(grabber()!, 300, 450);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("is a centred dialog on medium and a side panel from expanded when asked", () => {
    setViewport({ width: 700 });
    const view = render(ui("side"));
    expect(dialog().className).not.toContain("sheet-side");
    expect(grabber()).toBeNull();
    setViewport({ width: 1024 });
    expect(dialog().className).toContain("sheet-side");
    expect(document.querySelector(".scrim")?.className).toContain("scrim-side");
    view.rerender(ui("center"));
    expect(dialog().className).not.toContain("sheet-side");
  });

  it("opens at the detent it was given every time", () => {
    setViewport(PHONE);
    const view = render(<Sheet open onClose={() => {}} label="Panel" detent="large">x</Sheet>);
    expect(dialog().getAttribute("data-detent")).toBe("large");
    view.unmount();
  });
});

describe("Menu", () => {
  const onSelect = vi.fn();
  const items: MenuItem[] = [{ label: "Rename", onSelect }, { label: "Duplicate", onSelect: vi.fn() }, "sep", { label: "Delete", danger: true, onSelect: vi.fn() }];
  const ui = () => <Menu trigger={(t) => <button {...t}>More</button>} items={items} />;
  const open = () => fireEvent.click(screen.getByRole("button", { name: "More" }));

  it("is a popover on a desktop", () => {
    render(ui());
    open();
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(document.querySelector(".action-sheet")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("stays a popover on compact with a mouse, and on a touch tablet", () => {
    setViewport({ width: 390, coarse: false, hover: true });
    render(ui());
    open();
    expect(document.querySelector(".action-sheet")).toBeNull();
    cleanup();
    setViewport({ width: 820, coarse: true, hover: false });
    render(ui());
    open();
    expect(document.querySelector(".action-sheet")).toBeNull();
  });

  it("is an action sheet with Cancel on compact with a coarse pointer", () => {
    setViewport(PHONE);
    render(ui());
    open();
    const sheet = document.querySelector<HTMLElement>(".action-sheet")!;
    expect(sheet).not.toBeNull();
    expect(within(sheet).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Rename", "Duplicate", "Delete"]);
    expect(within(sheet).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("is an action sheet on a phone on its side, but not in a short desktop window", () => {
    setViewport({ width: 844, height: 390, coarse: true, hover: false });
    render(<Menu trigger={(t) => <button {...t}>More</button>} items={[{ label: "One", onSelect: () => {} }]} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(document.querySelector(".action-sheet")).not.toBeNull();
    setViewport({ coarse: false, hover: true });
    expect(document.querySelector(".action-sheet")).toBeNull();
    expect(document.querySelector(".menu-pop")).not.toBeNull();
  });

  it("Cancel, the scrim and Escape close the action sheet; the page is unlocked again", () => {
    setViewport(PHONE);
    render(ui());
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    open();
    fireEvent.click(document.querySelector(".scrim-sheet")!);
    expect(screen.queryByRole("menu")).toBeNull();
    open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
  });

  it("keeps the same keyboard behaviour in both forms", () => {
    for (const viewport of [{}, PHONE]) {
      resetViewport();
      setViewport(viewport);
      onSelect.mockClear();
      const view = render(ui());
      open();
      const [rename, duplicate, del] = screen.getAllByRole("menuitem");
      expect(document.activeElement).toBe(rename);
      fireEvent.keyDown(document, { key: "ArrowDown" });
      expect(document.activeElement).toBe(duplicate);
      fireEvent.keyDown(document, { key: "End" });
      expect(document.activeElement).toBe(del);
      fireEvent.keyDown(document, { key: "ArrowDown" });
      expect(document.activeElement).toBe(rename);
      fireEvent.keyDown(document, { key: "ArrowUp" });
      expect(document.activeElement).toBe(del);
      fireEvent.click(rename);
      expect(onSelect).toHaveBeenCalledOnce();
      expect(screen.queryByRole("menu")).toBeNull();
      view.unmount();
    }
  });
});

describe("useItemMenu", () => {
  function List({ picked }: { picked: (k: string) => void }) {
    const menu = useItemMenu<string>((k) => [{ label: `Open ${k}`, onSelect: () => picked(k) }], { longPress: true });
    return (
      <>
        <button data-testid="row" {...menu.bind("alpha")} onClick={() => picked("click")}>
          Alpha
        </button>
        {menu.element}
      </>
    );
  }

  it("opens on right-click, at the pointer, and acts on its item", () => {
    const picked = vi.fn();
    render(<List picked={picked} />);
    fireEvent.contextMenu(screen.getByTestId("row"), { clientX: 120, clientY: 80 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open alpha" }));
    expect(picked).toHaveBeenCalledWith("alpha");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens from the keyboard (the context-menu key, Shift+F10) and returns focus", () => {
    render(<List picked={vi.fn()} />);
    const row = screen.getByTestId("row");
    row.focus();
    fireEvent.keyDown(row, { key: "ContextMenu" });
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(row);
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("opens on a long press on touch, as an action sheet, without also clicking", () => {
    vi.useFakeTimers();
    try {
      setViewport(PHONE);
      const picked = vi.fn();
      render(<List picked={picked} />);
      const row = screen.getByTestId("row");
      fireEvent.pointerDown(row, { pointerId: 1, pointerType: "touch", clientX: 50, clientY: 50 });
      act(() => void vi.advanceTimersByTime(520));
      expect(document.querySelector(".action-sheet")).not.toBeNull();
      fireEvent.click(row);
      expect(picked).not.toHaveBeenCalledWith("click");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a touch that moves, or lifts early, is not a long press", () => {
    vi.useFakeTimers();
    try {
      render(<List picked={vi.fn()} />);
      const row = screen.getByTestId("row");
      fireEvent.pointerDown(row, { pointerId: 1, pointerType: "touch", clientX: 50, clientY: 50 });
      fireEvent.pointerMove(row, { pointerId: 1, pointerType: "touch", clientX: 50, clientY: 90 });
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.queryByRole("menu")).toBeNull();
      fireEvent.pointerDown(row, { pointerId: 2, pointerType: "touch", clientX: 50, clientY: 50 });
      fireEvent.pointerUp(row, { pointerId: 2, pointerType: "touch" });
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("the click after a long press", () => {
    const longPress = (row: HTMLElement) => {
      fireEvent.pointerDown(row, { pointerId: 1, pointerType: "touch", clientX: 50, clientY: 50 });
      act(() => void vi.advanceTimersByTime(520));
      expect(document.querySelector(".action-sheet, .menu")).not.toBeNull();
    };
    const setup = () => {
      vi.useFakeTimers();
      setViewport(PHONE);
      const picked = vi.fn();
      render(<List picked={picked} />);
      return { picked, row: screen.getByTestId("row") };
    };
    afterEach(() => vi.useRealTimers());

    it("is swallowed when it comes right after the lift", () => {
      const { picked, row } = setup();
      longPress(row);
      fireEvent.pointerUp(row, { pointerId: 1, pointerType: "touch" });
      fireEvent.click(row);
      expect(picked).not.toHaveBeenCalledWith("click");
    });

    it("does not eat a later tap when the touch was cancelled and no click came", () => {
      const { picked, row } = setup();
      longPress(row);
      fireEvent.pointerCancel(row, { pointerId: 1, pointerType: "touch" });
      act(() => void vi.advanceTimersByTime(700));
      fireEvent.click(row);
      expect(picked).toHaveBeenCalledWith("click");
    });

    it("is forgotten at the next pointerdown", () => {
      const { picked, row } = setup();
      longPress(row);
      fireEvent.pointerCancel(row, { pointerId: 1, pointerType: "touch" });
      fireEvent.pointerDown(row, { pointerId: 2, pointerType: "touch", clientX: 50, clientY: 50 });
      fireEvent.pointerUp(row, { pointerId: 2, pointerType: "touch" });
      fireEvent.click(row);
      expect(picked).toHaveBeenCalledWith("click");
    });
  });
});

describe("PageHeader", () => {
  it("renders the title, the count and the actions", () => {
    render(<PageHeader title="Piles" count="3 piles" actions={<button>New pile</button>} />);
    expect(screen.getByRole("heading", { level: 1, name: "Piles" })).toBeTruthy();
    expect(screen.getByText("3 piles").className).toContain("count");
    expect(screen.getByRole("button", { name: "New pile" })).toBeTruthy();
    expect(document.querySelector("header.page-head.large-title")).not.toBeNull();
  });

  it("leaves out the count line when there is none", () => {
    render(<PageHeader title="Library" />);
    expect(document.querySelector(".count")).toBeNull();
  });
});

describe("a dialog over a state change", () => {
  it("closing a menu opened over a dialog leaves the dialog's lock in place", () => {
    setViewport(PHONE);
    function Both() {
      const [open, setOpen] = useState(true);
      return (
        <Dialog open={open} onClose={() => setOpen(false)} label="Outer">
          <Menu trigger={(t) => <button {...t}>More</button>} items={[{ label: "Do", onSelect: () => {} }]} />
        </Dialog>
      );
    }
    render(<Both />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.body.style.overflow).toBe("hidden");
  });
});
