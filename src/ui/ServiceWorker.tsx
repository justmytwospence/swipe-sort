"use client";
import { useEffect } from "react";
import { startInstall } from "@/client/install";

/** Registers the service worker and starts listening for the install prompt. Renders nothing. */
export function ServiceWorker() {
  useEffect(() => startInstall(), []);
  return null;
}
