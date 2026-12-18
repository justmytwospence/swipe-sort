# Platforms

SwipeSort is one web app. Desktop browsers, phone browsers, the installed PWA, the iOS app and (later) the Android app all run the same pages from the same server. What differs between them is a thin layer of chrome and affordances, chosen by three independent questions. This document is the contract for that layer; new UI should follow it rather than adding one-off breakpoints or device checks.

## Surfaces

| Surface | How it runs | Origin | Status |
|---|---|---|---|
| Desktop web | Browser | `swipesort.net` | Live |
| Mobile web | Browser | `swipesort.net` | Live |
| PWA | Installed from the browser (home screen) | `swipesort.net` | Live (#13) |
| iOS app | Capacitor shell (WKWebView) loading the live site | `swipesort.net` / `staging.swipesort.net` | Planned (TestFlight) |
| Android app | Capacitor shell (Android WebView) loading the live site | same | Designed for, not built |

The native shells load the deployed site (`server.url`), not a bundled copy. The app is server-rendered with cookie sessions, so bundling it would mean a second, client-only app. Loading the site keeps the origin, cookies, same-origin checks and passkey domain identical to the browser, and means web changes reach the apps with no new native build. The shells add only what a web page cannot do (see "Native layer").

## The three axes

Never branch on a single "is mobile" flag. Layout, affordances and skin are decided separately.

### 1. Space → layout and navigation

Width classes follow Material 3 window size classes. They are the only layout breakpoints in the codebase; `src/ui/adaptive.ts` exports them for JS, and CSS uses the same numbers.

| Class | Width | Navigation | Layout |
|---|---|---|---|
| Compact | < 600 | Bottom tab bar | Single pane; detail pushes full-screen; dialogs become bottom sheets |
| Medium | 600–839 | Icon rail | List with an optional supporting pane; dialogs centred |
| Expanded | 840–1199 | Full rail with labels and recent piles | List-detail; analysis gets a side panel |
| Large | ≥ 1200 | Full rail | Adds the inspector as a permanent column |

Height-compact (< 480) marks a landscape phone. It keeps compact chrome (no rail) but lets Play, Tiers and charts use the width.

The app shell (rail vs tab bar, safe areas) uses viewport media queries. Everything inside a pane adapts with container queries on the pane (`ws`, `ins`, `pub`), so the same component works in a phone screen, a side panel and a desktop pane.

### 2. Input → affordances

| Capability | Query | What it enables |
|---|---|---|
| Fine pointer with hover | `(hover: hover) and (pointer: fine)` | Hover reveals, tooltips, shortcut hints, right-click context menus, hover-to-preview |
| Coarse pointer | `(pointer: coarse)` | 44px targets, long-press for context actions, tap-to-pin chart tooltips, menus as action sheets |
| Keyboard | always | Shortcuts and the command palette work at every width; hints are shown only with a fine pointer |

Hover styles are always wrapped in `@media (hover: hover)` so they never stick on touch.

### 3. Platform → skin

Set once, before paint, as attributes on `<html>`:

- `data-platform="web" | "ios" | "android"`
- `data-shell="browser" | "pwa" | "native"`

The native shells append `SwipeSortApp/<version> (<platform>)` to the user agent; the bootstrap script reads it. Without it, `data-platform` is `web` (iOS Safari is still `web`: it gets iOS-friendly touch behaviour from the input axis, not a fake native skin). `data-shell="pwa"` comes from `display-mode: standalone`.

| Element | Web (desktop) | Web (touch) / PWA | iOS app | Android app (later) |
|---|---|---|---|---|
| Primary navigation | Rail (by width) | Tab bar or rail (by width) | Tab bar or rail, iOS spacing | Navigation bar or rail, Material spacing |
| Page title | Standard header | Standard header | Large title collapsing on scroll | Top app bar |
| Back | Browser back / in-app link | Same | Edge swipe-back (native gesture) | Predictive back (native) |
| Dialog / options | Centred dialog, popover menus | Bottom sheet, action-sheet menus | Sheet with detents and a grabber | Modal bottom sheet |
| Share | Copy link | `navigator.share` | System share sheet (native) | System share sheet (native) |
| Haptics | none | none (iOS Safari has none) | Native | Native |
| Sign in with Hardcover/Trakt | Same-window redirect | Same | System browser sheet (`ASWebAuthenticationSession`) | Custom Tab |
| Type | DM Sans / Newsreader | same | same, scaled by Dynamic Type | same, scaled by font size |

Identical everywhere: brand colour and themes, type families and scale ratios, content and copy, URLs, information architecture, every domain component (comparison cards, tier board, rankings, charts).

Platform skins override semantic tokens (`[data-platform="ios"] { … }`); components never test the platform themselves. The only JS that knows the platform is `src/client/native.ts`.

## Parity rule

Every feature is reachable on a phone. Desktop-first features get a touch form rather than being cut:

| Desktop | Touch equivalent |
|---|---|
| Hover tooltip | Tap to pin |
| Right-click menu | Long-press action sheet |
| Keyboard shortcut | Visible control (shortcuts still work with a keyboard) |
| Drag and drop | Drag, plus a "Move to…" action |
| Side-by-side panes | Push navigation, or a sheet |
| Dense chart | Focus mode, landscape layout, table view |

### Parity matrix

Gaps found in the audit that the adaptive work closes. "—" means already fine.

| View | Compact gaps | Medium / landscape gaps |
|---|---|---|
| Shell | No top safe-area inset outside Play and public pages; first render is the desktop layout | — |
| Play | — (the native shell adds haptics) | Landscape works; check height-compact |
| Tiers | No keyboard drag; no "Move to…" path | — |
| Ranking | No keyboard drag; no "Move to…" path | — |
| Insights | Hover-only reveal at `insights.css:500` needs a touch check | Focus mode for each chart |
| Inspector | Dialog below 1200 is correct | Use a side panel from expanded, not only large |
| Menus | Always a popover; should be an action sheet | — |
| Pile editor | Hover-only reveal at `editor.css:290` | Breakpoints at 960/760 move to classes |
| Library | Desktop flash on first render (`useMedia`) | — |
| Share | Check preview density at compact | — |
| Account | — | — |

## Native layer

The shells are deliberately thin. Each item is something a web page cannot do or does badly in a web view.

- **Passkeys:** work in the web view once the app is associated with the domain (`webcredentials:` entitlement plus `/.well-known/apple-app-site-association`; Android uses `/.well-known/assetlinks.json` and the WebView WebAuthn flag). The relying party stays the site's hostname, so passkeys made on the web work in the app and vice versa.
- **Sign in with Hardcover or Trakt:** providers reject embedded web views, so the app opens the system browser session. The server cannot hand a cookie back across that boundary, so:
  1. The web view calls `GET /api/auth/start?native=ios` (or the link route). For linking, the server first returns a one-time ticket URL so the system browser gets its own binding cookie.
  2. The system browser completes the provider's consent. Our callback verifies state and binding, exchanges the code, identifies the account, and seals the result in `auth_handoffs` for 60 seconds instead of setting a session.
  3. The callback redirects to `swipesort://auth?code=…` (`swipesort-staging://` for staging). The app catches it, closes the sheet, and the web view calls `POST /api/auth/handoff` with the code.
  4. That request, from the web view with its own cookies, finishes the login or link with the usual session-binding checks. Codes are single use.
     - A code is 32 random bytes, stored only as a hash, valid for 60 seconds and deleted when read, whatever the outcome. A refused code (unknown, expired, replayed) is a `400 invalid_code`; a link code redeemed from any session but the one that started the link is a `403 switched`. Provider-level outcomes (identity already taken, disconnected) come back as `200 { returnTo }` pointing at the same page and query the web flow redirects to.
     - A link starts with `POST /api/account/link/:provider { native }`, which returns `{ url }` for `/api/auth/native/link?ticket=…`: a one-time, 60-second ticket bound to the account and session. Opening it in the system browser sets that browser's `bs_oauth` cookie and redirects to the provider.
     - The return scheme comes from `APP_ORIGIN` (`swipesort`, or `swipesort-staging` on a `staging.` host); `NATIVE_URL_SCHEME` overrides it. Errors return to `<scheme>://auth?error=<reason>`.
- **Haptics:** comparison choice, tier assignment, undo, round finished, drag pick-up and drop.
- **Share:** the system share sheet.
- **Back:** iOS edge swipe-back; Android predictive back forwarded from the shell.
- **Offline:** the native shells show a bundled offline page (Capacitor `errorPath`); the PWA uses `public/sw.js`. Neither caches signed-in pages or API responses.
- **Not native:** navigation chrome, lists, dialogs and every screen stay web-rendered and skinned. Native tab bars over a web view split the UI in two.

`src/client/native.ts` is the only bridge: `platform()`, `haptic(kind)`, `share(data)`, `openAuthSession(url)`. On the web each falls back (`navigator.share`, no-op haptics, normal redirect).

## Apps and environments

| | Production | Staging |
|---|---|---|
| Branch | `main` | `dev` |
| Web origin | `https://swipesort.net` | `https://staging.swipesort.net` |
| iOS bundle id | `net.swipesort.app` | `net.swipesort.app.staging` |
| App name | SwipeSort | SwipeSort Staging |
| URL scheme | `swipesort` | `swipesort-staging` |
| Android package (later) | `net.swipesort.app` | `net.swipesort.app.staging` |

Native builds are automated: `.github/workflows/ios.yml` builds and uploads to TestFlight on pushes to `dev` (staging app) and `main` (production app), only when the native project, Capacitor config or native dependencies change. Web changes ship through Vercel alone and appear in the apps on next launch.

## Adding Android

Designed to be additive:

1. `npx cap add android`; two product flavors with the package ids above.
2. Serve `/.well-known/assetlinks.json` (already a route; set `ANDROID_ASSET_LINKS`).
3. Enable WebView WebAuthn (`androidx.webkit` `WEB_AUTHENTICATION_SUPPORT_FOR_APP`) in the shell.
4. Implement `openAuthSession` with a Custom Tab and the same handoff.
5. Forward predictive back to the web view's history.
6. Add the Material skin tokens under `[data-platform="android"]`.
7. A Gradle job in CI uploading to Play internal testing.
