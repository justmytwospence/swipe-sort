// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NATIVE_COMMAND_EVENT, nativeEditorSelection, useNativeControls } from "@/ui/useNativeControls";

afterEach(() => { cleanup(); Reflect.deleteProperty(window, "webkit"); });

const mount = (callback = vi.fn()) => {
  function Host({ count }: { count: number }) {
    const accepted = useNativeControls({ surface: "editor", count, edit: false, summary: "books", preview: true, saving: false, modal: false }, callback);
    return <output>{accepted ? "Native" : "Web"}</output>;
  }
  return { ...render(<Host count={1} />), Host, callback };
};

const handler = (postMessage: (message: Record<string, unknown>) => unknown) => {
  Object.assign(window, { webkit: { messageHandlers: { swipesort: { postMessage } } } });
};

it("keeps the web controls when there's no handler or the old app doesn't acknowledge them", async () => {
  mount();
  await act(async () => {});
  expect(screen.getByText("Web")).toBeTruthy();
  cleanup();
  handler(() => null);
  mount();
  await act(async () => {});
  expect(screen.getByText("Web")).toBeTruthy();
});

it("honors commands only for the latest acknowledged state, once per sequence", async () => {
  let state: Record<string, unknown> = {};
  const send = vi.fn((message: Record<string, unknown>) => {
    if (message.type === "nativeControls") state = message;
    return true;
  });
  handler(send);
  const { callback, Host, rerender, unmount } = mount();
  await screen.findByText("Native");
  const first = state;
  rerender(<Host count={2} />);
  await waitFor(() => expect(state.revision).not.toBe(first.revision));
  await act(async () => {});
  const command = (version: Record<string, unknown>, sequence: number, name = "preview") => {
    window.dispatchEvent(new CustomEvent(NATIVE_COMMAND_EVENT, { detail: { id: version.id, revision: version.revision, sequence, command: name } }));
  };
  command(first, 1);
  command(state, 2, "arbitrary");
  expect(callback).not.toHaveBeenCalled();
  command(state, 3);
  command(state, 3);
  expect(callback).toHaveBeenCalledExactlyOnceWith("preview", undefined);
  unmount();
  expect(send).toHaveBeenLastCalledWith({ type: "nativeControlsEnd", id: state.id });
});

it("accepts only valid IDs from the one-shot native selection", async () => {
  let received = false;
  handler((message) => {
    expect(message).toEqual({ type: "nativeEditorSelection" });
    if (received) return [];
    received = true;
    return [1, "2", 3, -4, 1.5];
  });
  expect(await nativeEditorSelection()).toEqual([1, 3]);
  expect(await nativeEditorSelection()).toEqual([]);
});
