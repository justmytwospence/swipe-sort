# Platforms

SwipeSort is one web app. Desktop browsers, phone browsers and the installed PWA run the same pages from the same server; the iOS app (and later the Android app) draws its main screens natively but gets every piece of data and every action from those same pages, through a hidden bridge page. What differs between the web surfaces is a thin layer of chrome and affordances, chosen by three independent questions. This document is the contract for that layer and for the native apps; new UI should follow it rather than adding one-off breakpoints or device checks.

## Surfaces

| Surface | How it runs | Origin | Status |
|---|---|---|---|
| Desktop web | Browser | `swipesort.net` | Live |
| Mobile web | Browser | `swipesort.net` | Live |
| PWA | Installed from the browser (home screen) | `swipesort.net` | Live (#13) |
| iOS app | Native SwiftUI app (Liquid Glass, iOS 26+); data and actions from a hidden web view on the site's `/native/bridge`; long-tail screens are the site's pages in a web view | `swipesort.net` / `staging.swipesort.net` | TestFlight (#29) |
| Android app | Native Compose UI over the same bridge page | same | Designed for, not built |

The apps never bundle the site or reimplement it. The bridge page runs the website's own client stores (engine worker, offline queue, cookies, passkeys) on the real origin, so ranking logic exists once, same-origin checks and the passkey domain are those of the browser, and web changes to the logic reach the apps with no new native build. `docs/native-bridge.md` is the wire contract between the page and the apps; "Native layer" below covers the rest.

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

The native apps' web views (the bridge page and the embedded web screens) append `SwipeSortApp/<version> (<platform>)` to the user agent; the bootstrap script reads it and sets `data-shell="native"`. Without it, `data-platform` is `web` (iOS Safari is still `web`: it gets iOS-friendly touch behaviour from the input axis, not a fake native skin). `data-shell="pwa"` comes from `display-mode: standalone`.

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
| Play | — (native in the iOS app) | Closed: checked at 844×390 |
| Tiers | Closed: keyboard drag, and "Move to …" in each tile's menu, also by holding it; on a phone a tap on a cover opens a tier picker, and each letter sorts within that tier | Closed: a phone on its side keeps the tap picker and action sheets |
| Ranking | Closed: keyboard drag, a 44px grip to drag by, and "Move to…" in each row's and unranked cover's menu | — |
| Insights | Closed: focus mode and a table for each chart; the Compare reveal is hover-only only where hover exists | Closed: controls beside the chart from expanded, in a Details sheet on a phone on its side |
| Inspector | Dialog below 1200 is correct | Closed: a side panel from expanded |
| Menus | Closed: an action sheet on a coarse pointer | — |
| Pile editor | Closed: the cover hover is wrapped in `(hover: hover)` | Closed: 960/760 moved to the `ed` container and the classes |
| Library | Closed: `useSizeClass` starts compact; one Filters button opens every filter in a sheet | — |
| Share | Closed: the preview scrolls in a bounded box, so Publish stays near | — |
| Account | — | — |

## Native layer

The iOS app (`ios/SwipeSort`) draws Piles, a pile’s Ranking and Tiers, Play, Quick Tier, Library, Account and Welcome in SwiftUI. The same account and library rules drive the web and native views.

- **Bridge:** one hidden `WKWebView` on `<origin>/native/bridge` (`Bridge/WebBridge.swift`), attached to the window at one point so WebKit never throttles it and the passkey sheet can present from it. It uses the default (persistent) data store and appends `SwipeSortApp/<CFBundleShortVersionString> (ios)` to the user agent. Native calls go through `callAsyncJavaScript` into `window.swipesortBridge.call(name, args)`; the page answers and pushes (`me`, `shelves`, `shelf`, `sync`) through the `swipesort` `WKScriptMessageHandlerWithReply`. Nothing is called before the page sends `{type:"ready"}`. When the page fails, returns an HTTP error, never says ready or its process dies, the app reloads it with backoff (1, 2, 4, 8, 16, then every 30 seconds) and at once when the network returns. `docs/native-bridge.md` has every call, push and shape.
- **Cold start offline:** the last signed-in account and pile list are cached, so a launch without the network shows them read-only until the bridge is up; choices made in a session are queued by the page's own IndexedDB queue and flush when it reconnects.
- **Web screens:** Insights charts, the pile editor’s form, Share, Methodology, Privacy and sign-in methods and data use a visible `WKWebView` (`UI/Web/WebScreen.swift`). The editor and Insights acknowledge a typed handshake before replacing their web chrome with native toolbars. Older app builds keep their web controls.
- **Liquid Glass:** glass only on the navigation and control layer: the system tab bar, navigation and bottom toolbars, sheets, menus, and Play's floating controls (one `GlassEffectContainer` each for the top and bottom controls). Covers, cards and list rows are content and never glass; there are no custom opaque bars and no `presentationBackground` on sheets; content scrolls under the bars. Only the primary action is tinted (Compare, Sign in with a passkey). SF for interface text, the system serif for item titles, the accent `#244BEA` (light) and `#91AFFF` (dark, with `#101A34` text on it), tier colours from the web tokens. Dynamic Type everywhere (Play's captions and controls adapt rather than truncate), Reduce Motion turns Play's movement into cross-fades, Reduce Transparency drops Play's blurred backdrop.
- **Play:** a full-screen cover zooming out of whatever opened it (a pile's Compare button, a pile card's swipe action, "Continue" above the tab bar). Two cards side by side and one drag over them: the pair follows the finger at 0.6× (easing off before it reaches the question or the controls); the card it leans toward grows to 1.08 and lifts with an accent ring and a check, the other shrinks to 0.92, dims and turns 4° away. Up skips (both fade, "Skip"), down is a tie (the cards meet, "Tie"). A release commits when its projected translation passes 28% of the width or 22% of the height (a finger that stopped before lifting has no momentum), else the pair springs back. The loser leaves off its edge, the winner settles in the middle and lifts away, the next pair springs in. Tapping a card chooses it; Tie, Skip, Undo and More (skip one side for the round, details, exclude) are glass buttons. Haptics: selection when crossing a threshold either way, a medium impact on commit, success at the end of a round. VoiceOver: each card is a "Choose <title>" button with Skip, Tie, Details and Exclude actions.
- **Passkeys:** WebAuthn in the bridge page (`passkey` call), through the domain association (`webcredentials:` entitlement plus `/.well-known/apple-app-site-association`). The relying party stays the site's hostname, so passkeys made on the web work in the app and vice versa.
- **Sign in with Hardcover or Trakt:** providers reject embedded web views, so the page asks the app for the system browser session (`{type:"authSession", url, scheme}`) and the app runs `ASWebAuthenticationSession` (`Bridge/NativeServices.swift`, non-ephemeral, callback scheme from Info.plist). The server cannot hand a cookie back across that boundary, so:
  1. The page opens `GET /api/auth/start?native=ios` (or the link route) in the system browser session. For linking, the server first returns a one-time ticket URL so the system browser gets its own binding cookie.
  2. The system browser completes the provider's consent. Our callback verifies state and binding, exchanges the code, identifies the account, and seals the result in `auth_handoffs` for 60 seconds instead of setting a session.
  3. The callback redirects to `swipesort://auth?code=…` (`swipesort-staging://` for staging). The session hands that URL back to the page.
  4. The page calls `POST /api/auth/handoff` with the code from its own cookies, which finishes the login or link with the usual session-binding checks. Codes are single use.
     - A code is 32 random bytes, stored only as a hash, valid for 60 seconds and deleted when read, whatever the outcome. A refused code (unknown, expired, replayed) is a `400 invalid_code`; a link code redeemed from any session but the one that started the link is a `403 switched`. Provider-level outcomes (identity already taken, disconnected) come back as `200 { returnTo }` pointing at the same page and query the web flow redirects to.
     - A link starts with `POST /api/account/link/:provider { native }`, which returns `{ url }` for `/api/auth/native/link?ticket=…`: a one-time, 60-second ticket bound to the account and session. Opening it in the system browser sets that browser's `bs_oauth` cookie and redirects to the provider.
     - The return scheme comes from `APP_ORIGIN` (`swipesort`, or `swipesort-staging` on a `staging.` host); `NATIVE_URL_SCHEME` overrides it. Errors return to `<scheme>://auth?error=<reason>`.
- **Haptics:** native screens use SwiftUI sensory feedback (Play as above; tier assignment, reorder and undo); pages' `{type:"haptic"}` messages play the same kinds.
- **Share:** the system share sheet, for the page's `{type:"share"}` message.
- **Dominant hand:** Left or Right in Account (saved to the account, so the site and every device agree; right by default). Compare and Quick tier put their close button in that hand's top corner.
- **Item actions in Play:** a long press on either card (web: `useItemMenu` with `longPress`; iOS: a context menu) offers Skip for this round, Details, Set tier and Exclude, the same as its More menu. Set tier does not answer the matchup; a round within a tier leaves it out.
- **Appearance:** System, Light or Dark in Account; web views follow it, and pages' `{type:"theme"}` messages are accepted and ignored (the app owns the theme).
- **Universal links:** an `https://<host>/s/<id>` link opens that pile.

`src/client/native.ts` is the only web code that knows about the app: `platform()`, `haptic(kind)`, `share(data)`, `statusBar(theme)`, `nativeAuthPlatform()` and `openAuthSession(url)`. On the web each falls back (`navigator.share` or the clipboard, no-op haptics and status bar, no auth session). In the app they post the messages above to `window.webkit.messageHandlers.swipesort` and await the reply; a missing handler or a thrown error falls back, never breaks the page. The Share dialog hands its link to `share` on a touch screen or in the app and copies it on a desktop.

Every Hardcover and Trakt sign-in and link goes through `src/client/signin.ts`: `signIn(provider, returnTo)`, `onSignInClick(…)` for sign-in links and `linkProvider(provider)`. On the web they are the same redirects as always (sign-in links keep their `href`). In the app they add `native=<platform>` (to the start URL, or the link POST), open the session, redeem the returned code at `POST /api/auth/handoff` and go to its `returnTo`; a provider error or a refused code lands where the web flow would (`/?signin=<reason>`, `/account?link=<reason>`), and backing out leaves the page as it was.

**Hardening, before Android:** bind each native code to a secret the app holds, PKCE-style: the app sends `challenge=SHA-256(verifier)` on the start URL, the server stores it on the attempt and the handoff row, and `POST /api/auth/handoff` requires the verifier. iOS does not need it, because `ASWebAuthenticationSession` delivers the callback only to the app that opened the session; Android Custom Tabs route a custom-scheme callback through the OS, where another app could register the same scheme.

## Apps and environments

| | Production | Staging |
|---|---|---|
| Branch | `main` | `dev` |
| Web origin | `https://swipesort.net` | `https://staging.swipesort.net` |
| iOS bundle id | `net.swipesort.app` | `net.swipesort.app.staging` |
| Installed app name | SwipeSort | SwipeSort |
| URL scheme | `swipesort` | `swipesort-staging` |
| Android package (later) | `net.swipesort.app` | `net.swipesort.app.staging` |

Native builds are automated: `.github/workflows/ios.yml` builds and uploads to TestFlight on pushes to `dev` (staging app) and `main` (production app), only when the native project or its build tooling changes. Web changes, including the bridge page and every embedded web screen, ship through Vercel alone and reach the apps on next launch.

## Native builds (iOS)

- **Project** (`ios/SwipeSort.xcodeproj`, committed, no generator and no dependencies): the `SwipeSort` app and `SwipeSortUITests` targets use folder-synchronized groups, so files added under `ios/SwipeSort` or `ios/SwipeSortUITests` join their target by themselves. Swift 6 with default MainActor isolation, iOS 26 and later, iPhone only, portrait. Three configurations from `ios/Config/*.xcconfig`: `Staging` and `Release` carry the bundle id, display name, URL scheme, host, entitlements (`Config/Staging.entitlements`, `Config/Release.entitlements`: `webcredentials:` and `applinks:` for the host) and icon; `Debug` is the staging identity talking to `http://localhost:3111` (`PORT=3111 pnpm test:app`, stub Hardcover and Trakt; the host must be `localhost`, the server's `APP_ORIGIN`, or its same-origin check refuses every write; Info.plist allows plain http to local addresses only, `NSAllowsLocalNetworking`). `SWIPESORT_ORIGIN` reaches the app as Info.plist `SwipeSortOrigin`. `ITSAppUsesNonExemptEncryption` false.
- **Icons:** Both configurations use the same layered Icon Composer bundle (`ios/SwipeSort/AppIcon.icon`) and installed name, SwipeSort. The ranked rows and dots come from `src/ui/sortMark.ts`. Regenerate the icon layers, web icons, and PWA assets with `pnpm exec tsx scripts/ios-icons.ts`.
- **Fixtures:** launched with `-uiFixture`, the app uses `FixtureBridge` instead of the site: the JSON in `ios/SwipeSort/Fixtures` (`me.json`, `shelves.json`, one `shelf-<id>.json` per pile, in the contract's shapes) with real Open Library covers; the films' `/api/artwork/<id>` posters are bundled as `poster-<id>` (`Assets.xcassets/FixturePosters`, abstract art generated for the fixtures). `-uiSignedOut` starts at the welcome screen, `-uiScreen pile|tiers|suggested|play|quick|account` opens a screen, `-uiDragPreview left|right|up|down` poses Play mid-drag, and `-appearance light|dark` sets the theme.
- **UI tests** (`ios/SwipeSortUITests`): `ScreenshotTests` saves every screen on fixtures in light and dark, plus Piles, Play, Ranking, Welcome, the suggested-tier review and a longer session at the largest accessibility text size, as attachments (`xcrun xcresulttool export attachments --path <result> --output-path <dir>`). `PlayGestureTests` drives the comparison gesture: short drags spring back, swipes left, right, up and down commit, a tap chooses, undo goes back; `testRecordRound` plays a session slowly for screen recordings (`xcrun simctl io <device> recordVideo`). `LiveTests` run the Debug app against `PORT=3111 pnpm test:app` end to end and are skipped unless `SWIPESORT_LIVE=1` reaches the runner (`TEST_RUNNER_SWIPESORT_LIVE=1 xcodebuild test … -only-testing:SwipeSortUITests/LiveTests`): sign in with the stub Hardcover in the system sheet (the test taps the system prompt's Continue), wait for the import and All read, play ten pairs, tier an item and find both on the server through a second sign-in; Insights embedded without the web's chrome; Trakt linked, a movie pile and its `/api/artwork` posters; choices made with the app server down (`TEST_RUNNER_SWIPESORT_SERVER_PID=<test:app pid>`, the test sends it `SIGUSR1` and `SIGUSR2`) landing when it is back; and the passkey call up to the system.
- **CI** (`.github/workflows/ios.yml`, `Gemfile`, `ios/fastlane/Fastfile`), on GitHub's `xcode-27` image with Xcode 27.2 (App Store uploads need the iOS 27 SDK from April 2027). Pull requests into `dev` that touch `ios/**` build for the simulator and run the gesture and screenshot tests; the screenshots are kept as the `ios-screenshots` artifact. Pushes to `dev` and `main` (and `workflow_dispatch`; uploads never run locally) run `bundle exec fastlane beta configuration:<Staging|Release>` (`main` is Release, every other ref Staging). The lane sets the version from `package.json` and the build number to one more than the highest build in TestFlight or still processing, installs the Apple Distribution certificate and App Store profile with fastlane match (`ios/fastlane/Matchfile`, read-only from the private `justmytwospence/ios-certificates`; no build creates or revokes a certificate), archives and exports with manual signing, and uploads to TestFlight without waiting for processing. Each app's "Internal" group has access to every build. Secrets: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (base64 of the `.p8`), `MATCH_PASSWORD` (match's passphrase, Bitwarden item `ios-certificates`) and `MATCH_GIT_PRIVATE_KEY` (a read-only deploy key on the certificates repo); variable `APPLE_TEAM_ID`.
- **Locally** (Xcode 27; if `xcode-select` points at the Command Line Tools, prefix commands with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`): open `ios/SwipeSort.xcodeproj` and run the `SwipeSort` scheme against `PORT=3111 pnpm test:app`, or with `-uiFixture` (an argument in the scheme, off by default) for no server at all. From the shell: `xcodebuild -project ios/SwipeSort.xcodeproj -scheme SwipeSort -destination 'platform=iOS Simulator,name=iPhone 18 Pro' test -only-testing:SwipeSortUITests`.

## Adding Android

Native Compose UI over the same bridge page, designed to be additive:

1. A Kotlin app with two product flavors (the package ids above) hosting one hidden `WebView` on `/native/bridge`, with the same user-agent suffix, a JavaScript interface named `swipesort` and the calls, pushes and shapes of `docs/native-bridge.md`.
2. Serve `/.well-known/assetlinks.json` (already a route; set `ANDROID_ASSET_LINKS`) and enable WebView WebAuthn (`androidx.webkit` `WEB_AUTHENTICATION_SUPPORT_FOR_APP`) for passkeys in the bridge page.
3. Answer the page's `authSession` message with a Custom Tab and the same handoff, and add the PKCE-style binding above.
4. Native Piles, Ranking, Tiers and Play in Compose with Material 3 (the same gesture and thresholds as iOS); the long-tail screens as web views with `data-shell="native"`.
5. A Gradle job in CI uploading to Play internal testing.
