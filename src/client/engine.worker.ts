/// <reference lib="webworker" />
import { compute, type ComputeRequest } from "./compute";

const scope = self as unknown as DedicatedWorkerGlobalScope;
let latest = 0;

scope.onmessage = (e: MessageEvent<ComputeRequest>) => {
  latest = Math.max(latest, e.data.id);
  // Skip work that a newer request has already superseded.
  setTimeout(() => {
    if (e.data.id < latest) return;
    compute(e.data, (r) => scope.postMessage(r));
  }, 0);
};
