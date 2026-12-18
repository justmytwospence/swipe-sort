import type { Metadata } from "next";
import { NativeBridge } from "@/native/bridge";

// The native app's hidden web view (docs/native-bridge.md). Never shown, never indexed.
export const metadata: Metadata = { title: "Bridge", robots: { index: false, follow: false } };

export default function NativeBridgePage() {
  return <NativeBridge />;
}
