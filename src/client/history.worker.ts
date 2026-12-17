/// <reference lib="webworker" />
// Rank history runs apart from the engine worker so it never delays choosing the next comparison.
// Pure computation: no network, no database writes, nothing persisted.
import { rankHistory, type HistoryInput, type HistoryPoint } from "@/engine/history";

export type HistoryResult = { points: HistoryPoint[] } | { error: true };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<HistoryInput>) => {
  let result: HistoryResult;
  try {
    result = { points: rankHistory(e.data) };
  } catch {
    result = { error: true };
  }
  scope.postMessage(result);
};
