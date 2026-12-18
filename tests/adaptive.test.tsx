// @vitest-environment jsdom
// Space and input as hooks: the four size classes, height-compact, coarse and hover, all read from
// matchMedia, with a compact, touch-first answer until the client has hydrated.
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { HEIGHT_COMPACT, SIZE, sizeClassOf, useHeightCompact, useInput, useSizeClass } from "@/ui/adaptive";
import { installDomPolyfills, PHONE, resetViewport, setViewport } from "./ui-support";

installDomPolyfills();
afterEach(() => {
  cleanup();
  resetViewport();
});

function Probe() {
  const size = useSizeClass();
  const { coarse, hover } = useInput();
  const short = useHeightCompact();
  return <output data-testid="p">{`${size} ${coarse ? "coarse" : "fine"} ${hover ? "hover" : "nohover"} ${short ? "short" : "tall"}`}</output>;
}
const read = () => screen.getByTestId("p").textContent;

describe("size classes", () => {
  it("publishes the Material 3 edges and the landscape-phone height", () => {
    expect(SIZE).toEqual({ compact: 600, medium: 840, expanded: 1200 });
    expect(HEIGHT_COMPACT).toBe(480);
  });

  it("sizeClassOf puts each edge in the class above it", () => {
    expect([0, 390, 599].map(sizeClassOf)).toEqual(["compact", "compact", "compact"]);
    expect([600, 700, 839].map(sizeClassOf)).toEqual(["medium", "medium", "medium"]);
    expect([840, 1024, 1199].map(sizeClassOf)).toEqual(["expanded", "expanded", "expanded"]);
    expect([1200, 1440].map(sizeClassOf)).toEqual(["large", "large"]);
  });

  it.each([
    [390, "compact"],
    [599, "compact"],
    [600, "medium"],
    [700, "medium"],
    [839, "medium"],
    [840, "expanded"],
    [1024, "expanded"],
    [1199, "expanded"],
    [1200, "large"],
    [1440, "large"],
  ])("a %ipx window is %s", (width, expected) => {
    setViewport({ width });
    render(<Probe />);
    expect(read()).toMatch(new RegExp(`^${expected} `));
  });

  it("follows a resize without remounting", () => {
    setViewport({ width: 1440 });
    render(<Probe />);
    expect(read()).toMatch(/^large /);
    setViewport({ width: 700 });
    expect(read()).toMatch(/^medium /);
    setViewport({ width: 390 });
    expect(read()).toMatch(/^compact /);
    setViewport({ width: 1024 });
    expect(read()).toMatch(/^expanded /);
  });

  it("marks a landscape phone: wide, but under 480px high", () => {
    setViewport({ width: 844, height: 390 });
    render(<Probe />);
    expect(read()).toBe("expanded fine hover short");
    setViewport({ height: 480 });
    expect(read()).toMatch(/tall$/);
    setViewport({ height: 479 });
    expect(read()).toMatch(/short$/);
  });
});

describe("input", () => {
  it("reads a mouse, a finger, and a device that has both", () => {
    render(<Probe />);
    expect(read()).toMatch(/ fine hover /);
    setViewport({ coarse: true, hover: false });
    expect(read()).toMatch(/ coarse nohover /);
    setViewport({ coarse: true, hover: true });
    expect(read()).toMatch(/ coarse hover /);
  });
});

describe("before hydration", () => {
  it("renders compact markup for a finger, never the desktop's, on the server", () => {
    setViewport({ width: 1440 });
    expect(renderToString(<Probe />)).toContain("compact coarse nohover tall");
  });

  it("falls back to compact with no hover where matchMedia does not exist", () => {
    const original = window.matchMedia;
    Reflect.deleteProperty(window, "matchMedia");
    try {
      render(<Probe />);
      expect(read()).toBe("compact fine nohover tall");
    } finally {
      window.matchMedia = original;
    }
  });
});

describe("phone preset", () => {
  it("is compact with a coarse pointer", () => {
    setViewport(PHONE);
    render(<Probe />);
    expect(read()).toBe("compact coarse nohover tall");
  });
});
