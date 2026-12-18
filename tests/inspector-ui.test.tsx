// @vitest-environment jsdom
// The Inspector's four forms: permanent column, side panel, centred dialog, bottom sheet.
import "fake-indexeddb/auto";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Inspector } from "@/ui/Inspector";
import { FakeServer, installDomPolyfills, makeSnapshot, PHONE, resetViewport, setViewport } from "./ui-support";

installDomPolyfills();
beforeEach(() => {
  vi.stubGlobal("fetch", new FakeServer().fetch);
});
afterEach(() => {
  resetViewport();
  cleanup();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Inspector across size classes", () => {
  const props = () => ({ onClose: vi.fn(), onCompare: vi.fn(), onPlace: vi.fn(), onTier: vi.fn(), onExclude: vi.fn(), onRestore: vi.fn(), onInspect: vi.fn() });
  const show = () => render(<Inspector snap={makeSnapshot()} entityKey="b:1" {...props()} />);

  it("is the permanent column on large", () => {
    setViewport({ width: 1440 });
    show();
    expect(screen.getByRole("complementary", { name: "Book details" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a side panel on expanded", () => {
    setViewport({ width: 1024 });
    show();
    expect(screen.getByRole("dialog", { name: "Book details" }).className).toContain("sheet-side");
  });

  it("is a centred dialog on medium and a large bottom sheet on compact", () => {
    setViewport({ width: 700 });
    show();
    expect(screen.getByRole("dialog", { name: "Book details" }).className).not.toContain("sheet-side");
    expect(document.querySelector(".grabber")).toBeNull();
    cleanup();
    setViewport(PHONE);
    show();
    expect(screen.getByRole("dialog", { name: "Book details" }).getAttribute("data-detent")).toBe("large");
    expect(document.querySelector(".grabber")).not.toBeNull();
  });
});
