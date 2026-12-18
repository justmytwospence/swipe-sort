// The native shells (docs/platforms.md, "Native builds"). They load the deployed site rather than a
// bundled copy, so this file only says where the site is and how the web view behaves. `cap sync`
// copies it into the native project, so set the environment before syncing:
//   CAP_SERVER_URL  https://staging.swipesort.net (default) or https://swipesort.net
//   CAP_APP_ID      net.swipesort.app.staging (default) or net.swipesort.app
// On iOS the bundle id, name, URL scheme and entitlements come from the build configuration
// (ios/App/Config/*.xcconfig); the CI lane syncs the matching server URL and checks they agree.
import type { CapacitorConfig } from "@capacitor/cli";
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
const server = new URL(process.env.CAP_SERVER_URL || "https://staging.swipesort.net");

const config: CapacitorConfig = {
  appId: process.env.CAP_APP_ID || "net.swipesort.app.staging",
  appName: "SwipeSort",
  // Only the offline page (and an index the shell never shows): everything else comes from the server.
  webDir: "native/www",
  server: {
    url: server.origin,
    // Shown when the site cannot be reached; relative to webDir.
    errorPath: "offline.html",
  },
  ios: {
    // The bootstrap reads this suffix to set data-platform="ios" (src/client/native.ts, NATIVE_UA).
    appendUserAgent: ` SwipeSortApp/${version} (ios)`,
    // The web layer pads for the safe areas itself (viewport-fit=cover, env(safe-area-inset-*)).
    contentInset: "never",
  },
  plugins: {
    SplashScreen: {
      // The launch screen already matches the theme; hide it as soon as the web view is up.
      launchShowDuration: 300,
      launchFadeOutDuration: 200,
      showSpinner: false,
    },
    Keyboard: {
      // Shrink the web view above the keyboard, so inputs pinned to the bottom stay visible.
      resize: "native",
      resizeOnFullScreen: true,
    },
  },
};

export default config;
