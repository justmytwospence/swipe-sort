// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prompt } from "@/domain/types";
import type { ShelfSnapshot } from "@/client/store";
import { Play, type PlayProps } from "@/ui/Play";
import { FakeServer, installDomPolyfills, makeSnapshot } from "./ui-support";

installDomPolyfills();

beforeEach(() => {
  vi.stubGlobal("fetch", new FakeServer().fetch);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const withCovers = (snap: ShelfSnapshot): ShelfSnapshot => ({
  ...snap,
  entities: new Map([...snap.entities].map(([k, e]) => [k, { ...e, covers: [{ url: `https://img.test/${k}.jpg`, color: null, width: 100, height: 150 }] }])),
});
const at = (snap: ShelfSnapshot, prompt: Prompt | null): ShelfSnapshot => ({ ...snap, round: { ...snap.round!, prompt } });

function setup(snap = withCovers(makeSnapshot())) {
  const props = {
    snap,
    shelfName: "Test",
    question: "Which book did you like more?",
    onExit: vi.fn(),
    onChoose: vi.fn(),
    onSkip: vi.fn(),
    onSkipSide: vi.fn(),
    onExclude: vi.fn(),
    onTier: vi.fn(),
    onUndo: vi.fn(),
    onAnother: vi.fn(),
    onEdit: vi.fn(),
    onRestoreView: vi.fn(),
    onPalette: vi.fn(),
    onHelp: vi.fn(),
  } satisfies PlayProps;
  const view = render(<Play {...props} />);
  const show = (next: ShelfSnapshot) => view.rerender(<Play {...props} snap={next} />);
  const side = (s: "a" | "b") => view.container.querySelector(`.cand.${s}`) as HTMLElement;
  return { props, show, side, ...view };
}

const title = (el: HTMLElement) => el.querySelector(".cand-title")?.textContent;

describe("Play winner continuity", () => {
  it("keeps the winning cover's DOM node when the prompt changes around it", () => {
    const { show, side, props } = setup();
    const winner = side("a");
    const cover = winner.querySelector(".cand-cover")!;
    const img = winner.querySelector("img")!;
    const loser = side("b");
    expect(title(winner)).toBe("Book 1");

    show(at(props.snap, { a: "b:1", b: "b:3" }));
    expect(side("a")).toBe(winner);
    expect(side("a").querySelector(".cand-cover")).toBe(cover);
    expect(side("a").querySelector("img")).toBe(img);
    expect(title(side("a"))).toBe("Book 1");
    expect(title(side("b"))).toBe("Book 3");
    expect(side("b")).not.toBe(loser);

    // The same holds when the incumbent sits on the right.
    const incumbent = side("b");
    show(at(props.snap, { a: "b:4", b: "b:3" }));
    expect(side("b")).toBe(incumbent);
    expect(title(side("b"))).toBe("Book 3");
    expect(title(side("a"))).toBe("Book 4");
  });

  it("keeps a right-hand winner in place", () => {
    const { show, side, props } = setup();
    const winner = side("b");
    show(at(props.snap, { a: "b:5", b: "b:2" }));
    expect(side("b")).toBe(winner);
    expect(title(side("a"))).toBe("Book 5");
  });

  it("does not carry a failed image over to a different book", () => {
    const { show, side, props } = setup();
    fireEvent.error(side("b").querySelector("img")!);
    expect(side("b").querySelector("img")).toBeNull();
    expect(side("a").querySelector("img")).not.toBeNull();

    show(at(props.snap, { a: "b:1", b: "b:3" }));
    const img = side("b").querySelector("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe("https://img.test/b:3.jpg");
    expect(side("a").querySelector("img")).not.toBeNull();
  });

  it("keeps a retained winner's failed image failed", () => {
    const { show, side, props } = setup();
    fireEvent.error(side("a").querySelector("img")!);
    show(at(props.snap, { a: "b:1", b: "b:3" }));
    expect(side("a").querySelector("img")).toBeNull();
  });

  it("never dims the new challenger when it arrives before the leaving timer ends", () => {
    vi.useFakeTimers();
    const { show, side, props } = setup();
    fireEvent.click(side("a").querySelector(".cand-pick")!);
    expect(props.onChoose).toHaveBeenCalledWith("a");
    // The answered prompt is cleared optimistically: the outgoing pair is shown, loser dimmed.
    show(at(props.snap, null));
    expect(title(side("b"))).toBe("Book 2");
    expect(side("a").style.opacity).toBe("1");
    expect(side("b").style.opacity).toBe("0.35");

    // The next pair lands within the 280 ms window: neither side carries leaving opacity.
    show(at(props.snap, { a: "b:1", b: "b:3" }));
    expect(title(side("b"))).toBe("Book 3");
    expect(side("a").style.opacity).toBe("");
    expect(side("b").style.opacity).toBe("");

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(side("a").style.opacity).toBe("");
    expect(side("b").style.opacity).toBe("");
  });

  it("does not double-vote while an answer is leaving, even after the next pair arrives", () => {
    vi.useFakeTimers();
    const { show, side, props } = setup();
    const key = (k: string) => fireEvent.keyDown(document.body, { key: k });
    key("ArrowLeft");
    key("ArrowLeft");
    fireEvent.click(side("a").querySelector(".cand-pick")!);
    expect(props.onChoose).toHaveBeenCalledTimes(1);

    show(at(props.snap, { a: "b:1", b: "b:3" }));
    key("ArrowRight");
    fireEvent.click(side("b").querySelector(".cand-pick")!);
    expect(props.onChoose).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    key("ArrowRight");
    expect(props.onChoose).toHaveBeenCalledTimes(2);
    expect(props.onChoose).toHaveBeenLastCalledWith("b");
  });
});
