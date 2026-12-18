# Platforms

SwipeSort is one web app. Desktop browsers, phone browsers, the installed PWA, the iOS app and (later) the Android app all run the same pages from the same server. What differs between them is a thin layer of chrome and affordances, chosen by three independent questions. This document is the contract for that layer; new UI should follow it rather than adding one-off breakpoints or device checks.

## Surfaces

| Surface | How it runs | Origin | Status |
|---|---|---|---|
| Desktop web | Browser | `swipesort.net` | Live |
| Mobile web | Browser | `swipesort.net` | Live |
| PWA | Installed from the browser (home screen) | `swipesort.net` | Live (#13) |
| iOS app | Capacitor shell (WKWebView) loading the live site | `swipesort.net` / `staging.swipesort.net` | TestFlight (#22, #23) |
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

Height-compact (< 480) marks a landscape phone. With a coarse pointer it keeps compact chrome (no rail); a short desktop window keeps its rail. Either way Play, Tiers and charts use the width.

The app shell (rail vs tab bar, safe areas) uses viewport media queries. Everything inside a pane adapts with container queries on the pane (`ws`, `ins`, `pub`, `ed`), so the same component works in a phone screen, a side panel and a desktop pane.

In CSS the edges are `599px` / `600px`, `839px` / `840px` and `1199px` / `1200px` (width) and `479px` / `480px` (height). In code, `useSizeClass()`, `useHeightCompact()` and `useInput()` from `src/ui/adaptive.ts` read the same queries through `matchMedia`; they answer compact, with a finger and no hover, until the client has hydrated, so a phone never renders the desktop layout first. Never add a `useMedia`-style hook or a width number of your own.

**Safe areas.** The shell applies every inset (`--safe-top`, `--safe-right`, `--safe-bottom`, `--safe-left`, read once in `globals.css`): a screen inside it, Play included, never adds its own, and in a standalone PWA or the native app the top inset is the status bar. Pages outside the shell (the landing page, public pages, prose) and `position: fixed` elements use the tokens themselves.

**Documented exceptions.** These queries are not size classes, because they size a component from the room its pane has, not from the window:

| Container | Threshold | Why |
|---|---|---|
| `ws` (pile workspace) | 959, 679, 599, 479 (max), 800 (min) | Rank rows drop columns, the tier board takes its side tray, the toolbar wraps: all by the pane, which the inspector and the rail shrink |
| `ins` (insights) | 679 | Chart toolbars and legends stack in a narrow pane |
| `pub` (public page, share preview) | 640, 480 | The same body renders full-page and inside the share dialog |
| `ed` (pile editor) | 743 | The side preview needs a 744px pane; narrower, "Preview books" opens it in a dialog |
| `lane` (one tier row) | 71px high | A short row puts the letter and count side by side |

Everything else is on the four classes. Layout switches that were `760px` are now compact (`599px`), and their 44px touch targets moved to `(pointer: coarse)` where they belong.

### 2. Input → affordances

| Capability | Query | What it enables |
|---|---|---|
| Fine pointer with hover | `(hover: hover) and (pointer: fine)` | Hover reveals, tooltips, shortcut hints, right-click context menus, hover-to-preview |
| Coarse pointer | `(pointer: coarse)` | 44px targets, long-press for context actions, tap-to-pin chart tooltips, menus as action sheets |
| Keyboard | always | Shortcuts and the command palette work at every width; hints are shown only with a fine pointer |

Hover styles are always wrapped in `@media (hover: hover)` so they never stick on touch. A control that only appears on hover (a row's drag grip, a library cover's select circle, a ranking race's Compare button) is visible by default and hidden only inside that query, so a finger always has it.

`useInput()` is the JS form of the table: `coarse` and `hover` are independent, and a touch laptop can be both.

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

Platform skins override semantic tokens (`[data-platform="ios"] { … }`); components never test the platform themselves. The only JS that knows the platform is `src/client/native.ts`. Today the iOS skin sets the sheet grabber and corner radius and gives `PageHeader` a large title that collapses as the page scrolls; none of it moves layout.

### Shared surfaces

`src/ui/primitives.tsx` owns the pieces that change form by space and input, so a screen never decides for itself:

| Primitive | Compact (< 600) | Medium | Expanded and up |
|---|---|---|---|
| `Dialog` | Bottom sheet with a grabber; drag it down to dismiss | Centred | Centred |
| `Sheet` | Bottom sheet with `medium` (up to 60%) and `large` detents; drag the grabber to change detent or dismiss | Centred | Side panel (`placement="side"`) or centred |
| `Menu` | Action sheet with Cancel on a coarse pointer, else a popover | Popover | Popover |
| `useItemMenu` | The same menu for a list's items, from right-click, the context-menu key or Shift+F10, or a long press on touch | same | same |
| `PageHeader` | Title, count and actions; a large collapsing title on iOS | same | same |

Every modal surface locks the page behind it (counted, so a menu over a dialog keeps the lock), keeps Escape and a focus trap, and returns focus to what opened it. The Inspector is a `Sheet`: the permanent column on large, a side panel on expanded, a dialog on medium and a bottom sheet on compact.

**Moving without dragging.** Ranking and Tiers add dnd-kit's `KeyboardSensor` (Space picks up; arrows move a row, or a tile along its tier and between tiers; Space or Enter drops; Escape cancels) and give every row and tile a menu with "Move to…": a position in Ranking, a tier in Tiers. The selection bar has the same for a selection.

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
| Shell | Closed: the shell applies every inset; the rail is CSS-only, so first paint is right | — |
| Play | — (the native shell adds haptics) | Landscape works; check height-compact |
| Tiers | Closed: keyboard drag, and "Move to …" in each tile's menu | — |
| Ranking | Closed: keyboard drag, and "Move to…" in each row's menu | — |
| Insights | Closed: the Compare reveal is hover-only only where hover exists | Focus mode for each chart |
| Inspector | Dialog below 1200 is correct | Closed: a side panel from expanded |
| Menus | Closed: an action sheet on a coarse pointer | — |
| Pile editor | Closed: the cover hover is wrapped in `(hover: hover)` | Closed: 960/760 moved to the `ed` container and the classes |
| Library | Closed: `useSizeClass` starts compact | — |
| Share | Check preview density at compact | — |
| Account | — | — |

## Native layer

The shells are deliberately thin. Each item is something a web page cannot do or does badly in a web view.

- **Passkeys:** work in the web view once the app is associated with the domain (`webcredentials:` entitlement plus `/.well-known/apple-app-site-association`; Android uses `/.well-known/assetlinks.json` and the WebView WebAuthn flag). The relying party stays the site's hostname, so passkeys made on the web work in the app and vice versa.
- **Sign in with Hardcover or Trakt:** providers reject embedded web views, so the app opens the system browser session. The server cannot hand a cookie back across that boundary, so:
  1. The web view opens `GET /api/auth/start?native=ios` (or the link route) in the system browser session. For linking, the server first returns a one-time ticket URL so the system browser gets its own binding cookie.
  2. The system browser completes the provider's consent. Our callback verifies state and binding, exchanges the code, identifies the account, and seals the result in `auth_handoffs` for 60 seconds instead of setting a session.
  3. The callback redirects to `swipesort://auth?code=…` (`swipesort-staging://` for staging). The app catches it, closes the sheet, and the web view calls `POST /api/auth/handoff` with the code.
  4. That request, from the web view with its own cookies, finishes the login or link with the usual session-binding checks. Codes are single use.
     - A code is 32 random bytes, stored only as a hash, valid for 60 seconds and deleted when read, whatever the outcome. A refused code (unknown, expired, replayed) is a `400 invalid_code`; a link code redeemed from any session but the one that started the link is a `403 switched`. Provider-level outcomes (identity already taken, disconnected) come back as `200 { returnTo }` pointing at the same page and query the web flow redirects to.
     - A link starts with `POST /api/account/link/:provider { native }`, which returns `{ url }` for `/api/auth/native/link?ticket=…`: a one-time, 60-second ticket bound to the account and session. Opening it in the system browser sets that browser's `bs_oauth` cookie and redirects to the provider.
     - The return scheme comes from `APP_ORIGIN` (`swipesort`, or `swipesort-staging` on a `staging.` host); `NATIVE_URL_SCHEME` overrides it. Errors return to `<scheme>://auth?error=<reason>`.
- **Haptics:** comparison choice, tier assignment, undo, round finished, drag pick-up and drop.
- **Share:** the system share sheet.
- **Back:** iOS edge swipe-back (`allowsBackForwardNavigationGestures`); Android predictive back forwarded from the shell.
- **Status bar:** follows the page's resolved theme (`statusBar(theme)` from the theme provider); the web uses `theme-color`.
- **Universal links:** an `https://<host>/…` link for the app's own host opens that page in the shell.
- **Offline:** the native shells show a bundled offline page (`native/www/offline.html`, Capacitor `errorPath`) when the site cannot be reached, and go back to the site from it on "Try again" or when the connection returns; the PWA uses `public/sw.js`. Neither caches signed-in pages or API responses.
- **Not native:** navigation chrome, lists, dialogs and every screen stay web-rendered and skinned. Native tab bars over a web view split the UI in two.

`src/client/native.ts` is the only bridge: `platform()`, `haptic(kind)`, `share(data)`, `statusBar(theme)`, `nativeAuthPlatform()` and `openAuthSession(url)`. On the web each falls back (`navigator.share` or the clipboard, no-op haptics and status bar, no auth session). In a shell it calls `window.Capacitor.Plugins` defensively (no Capacitor dependency in the web bundle; a missing plugin or a thrown error falls back, never breaks the page): `Haptics` (`impact`, `notification`, `selectionStart/Changed/End`), `Share` (`share`), `StatusBar` (`setStyle`) and `AuthSession` (`open({ url })` resolves `{ url }` of the `<scheme>://auth?…` callback and rejects when the user backs out; `ios/App/App/AuthSessionPlugin.swift` wraps `ASWebAuthenticationSession`). The Share dialog hands its link to `share` on a touch screen or in a shell and copies it on a desktop.

Every Hardcover and Trakt sign-in and link goes through `src/client/signin.ts`: `signIn(provider, returnTo)`, `onSignInClick(…)` for sign-in links and `linkProvider(provider)`. On the web, and in a shell without `AuthSession`, they are the same redirects as always (sign-in links keep their `href`). Natively they add `native=<platform>` (to the start URL, or the link POST), open the session, redeem the returned code at `POST /api/auth/handoff` and go to its `returnTo`; a provider error or a refused code lands where the web flow would (`/?signin=<reason>`, `/account?link=<reason>`), and backing out leaves the page as it was.

**Hardening, before Android:** bind each native code to a secret the app holds, PKCE-style: the app sends `challenge=SHA-256(verifier)` on the start URL, the server stores it on the attempt and the handoff row, and `POST /api/auth/handoff` requires the verifier. iOS does not need it, because `ASWebAuthenticationSession` delivers the callback only to the app that opened the session; Android Custom Tabs route a custom-scheme callback through the OS, where another app could register the same scheme.

Haptics fire at a Play choice (`select`), tier assignment (`select`), undo (`impact`), round finished (`success`) and drag pick-up (`impact`) and drop (`select`).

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

## Native builds (iOS)

- **Capacitor** (`capacitor.config.ts`): `server.url` is the site (`CAP_SERVER_URL`, staging by default), `webDir` is `native/www` (only the offline page), `ios.appendUserAgent` adds ` SwipeSortApp/<package.json version> (ios)`, `ios.contentInset: never` (the web pads for safe areas), the keyboard resizes the web view (`native`) so bottom inputs stay visible, and the splash hides as soon as the web view is up. `cap sync ios` writes it into the native project, so sync with the right `CAP_SERVER_URL` before building; the fastlane lane refuses a mismatch.
- **Project** (`ios/App`, committed; Swift Package Manager, no CocoaPods): one `App` target and three configurations from `ios/App/Config/*.xcconfig`. `Staging` and `Release` carry the bundle id, display name, URL scheme, associated domains (`App/Staging.entitlements`, `App/Release.entitlements`: `webcredentials:` and `applinks:` for the host), and icon (`AppIconStaging` has an orange "STAGING" band). `Debug` is the staging identity for running from Xcode. iOS 16 and later, iPhone and iPad, `ITSAppUsesNonExemptEncryption` false.
- **Shell code** (`ios/App/App`): `SwipeSortViewController` registers `AuthSessionPlugin`, enables swipe-back, paints the theme background (`LaunchBackground`, light and dark) before the page, opens universal links, and only shows the offline page for real network failures. Plugins: `@capacitor/app`, `haptics`, `share`, `status-bar`, `keyboard`, `splash-screen`.
- **Icons and launch screen:** generated from the web icon by `pnpm tsx scripts/ios-assets.ts`; rerun it after changing `src/app/icon.svg` or the theme colours.
- **CI** (`.github/workflows/ios.yml`, `Gemfile`, `ios/fastlane/Fastfile`): on GitHub's `xcode-27` image with Xcode 27.2 (App Store uploads need the iOS 27 SDK from April 2027), `pnpm install`, `cap sync ios`, then `bundle exec fastlane beta configuration:<Staging|Release>` (`main` is Release, every other ref Staging). The lane sets the version from `package.json` and the build number to one more than the highest build in TestFlight or still processing, archives and exports with cloud-managed signing (`-allowProvisioningUpdates` and the App Store Connect API key: no certificates or profiles in the repo, no 2FA), revokes the Apple Development certificate Xcode created on the runner for the archive, and uploads to TestFlight without waiting for processing. Each app's "Internal" group has access to every build. Pull requests into `dev` from this repository that touch native files run the Staging lane too, so a native change can be tested on a phone before it merges. Secrets: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (base64 of the `.p8`; the key needs the Admin role for cloud signing); variable `APPLE_TEAM_ID`.
- **Locally** (needs Xcode): `pnpm install`, `CAP_SERVER_URL=https://staging.swipesort.net pnpm exec cap sync ios`, then open `ios/App/App.xcodeproj` and run the `App` scheme (Debug, staging identity).

## Adding Android

Designed to be additive:

1. `npx cap add android`; two product flavors with the package ids above.
2. Serve `/.well-known/assetlinks.json` (already a route; set `ANDROID_ASSET_LINKS`).
3. Enable WebView WebAuthn (`androidx.webkit` `WEB_AUTHENTICATION_SUPPORT_FOR_APP`) in the shell.
4. Implement the `AuthSession` plugin with a Custom Tab and the same handoff, and add the PKCE-style binding above.
5. Forward predictive back to the web view's history.
6. Add the Material skin tokens under `[data-platform="android"]`.
7. A Gradle job in CI uploading to Play internal testing.
