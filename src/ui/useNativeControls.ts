"use client";

import { useEffect, useRef, useState } from "react";
import { postNative } from "@/client/native";

export type NativeCommand = "save" | "preview" | "duplicate" | "delete" | "chart" | "previous" | "next" | "about";
export type NativeControlState =
  | { surface: "editor"; edit: boolean; count: number; summary: string; preview: boolean; saving: boolean; modal: boolean }
  | { surface: "insights"; chart: string; modal: boolean };

export const NATIVE_COMMAND_EVENT = "swipesort:native-control";
let nextController = 0;
const allowed = {
  editor: new Set<NativeCommand>(["save", "preview", "duplicate", "delete"]),
  insights: new Set<NativeCommand>(["chart", "previous", "next", "about"]),
};

/** Keep web controls visible until this visible web view explicitly accepts their native replacement. */
export function useNativeControls(state: NativeControlState | null, onCommand: (command: NativeCommand, value?: string) => void) {
  const [accepted, setAccepted] = useState(false);
  const command = useRef(onCommand);
  command.current = onCommand;
  const instance = useRef(0);
  const revision = useRef(0);
  const acknowledged = useRef(0);
  const lastCommand = useRef(0);
  const surface = state?.surface;
  const serialized = state == null ? null : JSON.stringify(state);

  useEffect(() => {
    if (!surface) return;
    const id = ++nextController;
    instance.current = id;
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.id !== id || detail.revision !== acknowledged.current || !Number.isSafeInteger(detail.sequence) || detail.sequence <= lastCommand.current || !allowed[surface].has(detail.command)) return;
      lastCommand.current = detail.sequence;
      command.current(detail.command, typeof detail.value === "string" ? detail.value : undefined);
    };
    window.addEventListener(NATIVE_COMMAND_EVENT, receive);
    return () => {
      window.removeEventListener(NATIVE_COMMAND_EVENT, receive);
      acknowledged.current = 0;
      instance.current = 0;
      setAccepted(false);
      void postNative({ type: "nativeControlsEnd", id });
    };
  }, [surface]);

  useEffect(() => {
    if (serialized == null) return;
    const id = instance.current;
    const current = ++revision.current;
    let live = true;
    void postNative({ type: "nativeControls", id, revision: current, state: JSON.parse(serialized) }).then((r) => {
      if (!live || instance.current !== id) return;
      const ok = r.kind === "ok" && r.reply === true;
      acknowledged.current = ok ? current : 0;
      setAccepted(ok);
    });
    return () => { live = false; };
  }, [serialized]);
  return !!surface && accepted;
}

export async function nativeEditorSelection(): Promise<number[]> {
  const r = await postNative({ type: "nativeEditorSelection" });
  return r.kind === "ok" && Array.isArray(r.reply) ? r.reply.filter((id): id is number => Number.isSafeInteger(id) && id > 0) : [];
}

export async function completeNativeEditor(result: "saved" | "deleted", id: string): Promise<boolean> {
  const r = await postNative({ type: "nativeEditorComplete", result, id });
  return r.kind === "ok" && r.reply === true;
}
