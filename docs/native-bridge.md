# Native bridge contract

The iOS app (and later Android) renders its main screens natively and gets its data and actions from a hidden web view on `/native/bridge` on the app's origin. That page runs the same client stores the website uses (engine worker, offline queue, cookies, passkeys), so ranking logic exists once. This document is the wire contract between the page and the native app; both sides implement exactly this.

## Transport

- Native → page: `WKWebView.callAsyncJavaScript("return await window.swipesortBridge.call(name, args)", arguments: ["name": …, "args": …])`. `call` returns a JSON-serialisable value or throws `{code, message}` (`Error` with `.code`).
- Page → native: `window.webkit.messageHandlers.swipesort.postMessage(message)` (a `WKScriptMessageHandlerWithReply`; the reply is returned to the page as the promise result). Messages are plain JSON objects with a `type` field.
- The page sends `{type:"ready", version:1}` once `window.swipesortBridge` exists. Native calls nothing before that.
- All timestamps are ISO 8601 strings. All keys are `EntityKey` strings (`b:12`, `s:3`, `g:<uuid>`, `m:45`).

## Calls (native → page)

| name | args | result |
|---|---|---|
| `me` | `{}` | `Me` or `null` when signed out |
| `shelves` | `{units?: string[]}` | `ShelfSummary[]` (also starts pushing `shelves`), only piles of the listed `units` |
| `openShelf` | `{id}` | `ShelfView` (and starts pushing `shelf` for that id) |
| `closeShelf` | `{id}` | `null` (stops pushing it) |
| `dispatch` | `{id, action}` | `true` when accepted locally, `false` otherwise |
| `startRound` | `{id, request}` | `null`; request is `RoundRequest` (`{goal:"continue"\|"top"\|"focus"\|"quick", focus?, topN?, fresh?, compareTier?}`; `compareTier` (a tier letter, Continue only) asks only pairs of items in that tier, and fails with `invalid` when it holds fewer than two) |
| `quickSkip` | `{id}` | `null` |
| `undo` | `{id, within?}` | `true` if something was undone. `within` (a tier) is the session within a tier on screen: undo then stops where that session began |
| `keepAside` | `{id}` | `null`; saves the comparisons a conflict set aside whose two items can still be compared (`keepable` of them), drops the rest |
| `discardAside` | `{id}` | `null`; drops them all |
| `reloadShelf` | `{id}` | `null` |
| `sync` | `{provider:"hardcover"\|"trakt", start:boolean}` | `null` |
| `signIn` | `{provider}` | `"signedIn"` \| `"cancelled"` \| `"failed"` |
| `link` | `{provider}` | `"linked"` \| `"cancelled"` \| `"failed"` |
| `passkey` | `{purpose:"login"\|"create"\|"add"}` | `"ok"` \| `"cancelled"` \| error code string |
| `signOut` | `{}` | `null` |
| `setDisplayName` | `{name: string \| null}` | `null` |
| `setHandedness` | `{handedness: "left" \| "right"}` | `null`; pushes `me` with the new value |
| `libraryPage` | `{unit, importId?, query?, sort?, direction?, filters?, offset?, limit?}` | Revision, collection and filter choices, count, up to 60 display rows, next offset or null. |
| `libraryDetail` | `{unit, importId?, id}` | Row, display metadata, and book correction state if applicable. |
| `updateBooks` | `{ids, change:{kind,value}}` | `null`; applies shared library overrides and reloads the cache. Kinds: form, classification, label (add), labels (replace). |

Errors: a failed call throws an `Error` whose `code` (and `name`, so WebKit's `WKJavaScriptExceptionMessage` reads `<code>: <message>`) is one of `unknown_call`, `bad_request` (args that do not match this table), `offline`, `load_failed` (`shelves` could not load), the server's error code for a refused request (`unauthorized`, `reauth` from `link` when `recentAuth` is false, `not_found`, …), or `failed`. Details per call:

- `me` reloads the account. Signed out (a 401) is `null`, and if an account was loaded the page forgets it and pushes `me: null`. Offline it answers with the last loaded account, or throws `offline` when there is none.
- `shelves` leaves out piles whose `unit` the app cannot decode, in its result and in every later `shelves` push. `units` is the list the app supports (names this page does not know are ignored); without it the app gets `book`, `movie`, `show`, `season`, `episode` and `item`, the units from before apps could say. The app should still read an unknown `unit` as unknown rather than reject the message.
- `openShelf` resolves once the pile has loaded or failed to: a missing pile is a `ShelfView` with `status:"error"`, a `loadError`, `round:null` and no entities.
- `sync` starts the run and returns at once; progress comes as `sync` pushes. The page also imports on its own, as the website's shell does: Hardcover or Trakt on first sign-in or link, when the last sync is over a day old, and to resume an interrupted run (each tried once per account and last-sync time). A Hardcover import that finishes reloads the pile list (the first one makes "All read"), so the app calls `sync` only for an explicit Sync.
- `signIn` resolves `"signedIn"` only once the new account has loaded (and been pushed); a provider-side refusal (identity taken, disconnected) is `"failed"`. Outside the app (no message handler) both `signIn` and `link` are `"failed"`: the page never redirects.
- When the account changes (another sign-in, sign-out), open piles stop pushing; open them again.
- The page never navigates: a 401 from any call is reported as `unauthorized` instead of the website's move to `/`.

`action` is the web `Action` union: `{t:"judge",a,b,r:"a"|"b"|"tie"}`, `{t:"skip",a,b}`, `{t:"skipSide",key,other}`, `{t:"exclude",keys}`, `{t:"restore",keys}`, `{t:"tier",keys,tier:"S"|"A"|"B"|"C"|"D"|"F"|null,before:key|null}`, `{t:"place",keys,position}` (1-based).

## Pushes (page → native)

- `{type:"me", me: Me | null}` whenever the account changes.
- `{type:"shelves", shelves: ShelfSummary[]}` whenever the list reloads (filtered by the `units` of the last `shelves` call).
- `{type:"shelf", id, view: ShelfView}` whenever an open pile's snapshot changes (every local action, ack, recompute).
- `{type:"sync", provider, running:boolean, fetched:number|null, error:string|null}`.
- `{type:"libraryChanged", revision:number}` invalidates a native Library page after the shared stores change.
- Native services, which expect a reply: `{type:"haptic", kind:"select"|"success"|"warning"|"impact"}` → `null`; `{type:"share", title?, text?, url}` → `"shared"|"cancelled"`; `{type:"authSession", url, scheme}` → `{url}` or `{cancelled:true}` (`scheme` is `swipesort-staging` on a `staging.` host, else `swipesort`, the server's default; a server with `NATIVE_URL_SCHEME` set needs the app to use its own scheme); `{type:"theme", theme:"light"|"dark"}` → `null`.

## Visible web controls

This is separate from the hidden data bridge. The visible main-frame editor and Insights at the app's exact configured origin may send `{type:"nativeControls", id, revision, state}`. Only reply `true` replaces web controls. Editor state names its mode, count, summary, preview availability, saving and modal state; Insights names the chart and modal state. Commands arrive as a `swipesort:native-control` event with the same id and revision, a monotonic sequence and a fixed command name. Web ignores stale and repeated commands. `nativeControlsEnd` clears the matching controller; navigation clears the host.

A new editor launched from native Library can read selected IDs once with `nativeEditorSelection`. Selection is bound to the editor destination and never put in a URL. On a successful write, `nativeEditorComplete` acknowledges the saved/deleted pile id. The app refreshes and updates native navigation after dismissing the sheet. Without a capable host, the web editor navigates normally.

## Shapes

```ts
type Me = {
  account: { id: string; username: string; displayName: string | null; handedness: "left" | "right"; recentAuth: boolean };
  connections: { hardcover: Connection; trakt: Connection };
  passkeys: { id: string; createdAt: string; lastUsedAt: string | null }[];
};
type Connection = { available: boolean; state: "connected" | "reconnect" | "disconnected" | "none"; username: string | null; lastSyncedAt: string | null };

type Cover = { url: string; color: string | null; width: number | null; height: number | null } | null;
// url is absolute https for books and imported items; for movies and TV it is the origin-relative
// "/api/artwork/<id>", which needs the session cookie.

type Entity = { key: string; kind: "book" | "series" | "custom" | "item"; name: string; authors: string[]; covers: Cover[] };

type ShelfSummary = {
  id: string; unit: "book" | "movie" | "show" | "season" | "episode" | "item";
  name: string; question: string; lastActiveAt: string;
  size: number; placed: number; unplaced: number; judgments: number;
  top: Entity[]; preview: boolean; shared: boolean;
};

type ShelfView = {
  id: string; name: string; question: string; unit: ShelfSummary["unit"];
  copy: { singular: string; plural: string };            // "book"/"books", "movie"/"movies", …
  status: "loading" | "saved" | "saving" | "offline" | "conflict" | "error";
  message: string | null; loadError: string | null; staleCount: number;
  thinking: boolean; canUndo: boolean; canUndoSession: boolean; keepable: number;
  entities: Entity[];                                    // every active competitor
  order: string[];                                       // projection.order (ranked)
  unplaced: string[];                                    // projection.unplaced
  estimates: Record<string, { rank: number; lo: number; hi: number; mean: number; sd: number; suggested: Tier | null; boundary: boolean }>;
  tiers: Record<string, Tier>;                           // my tiers
  tierOrder: string[];                                   // presentation order within tiers
  excluded: string[];
  round: null | {
    goal: "continue" | "top" | "focus" | "quick";
    prompt: { a: string; b: string } | null;
    count: number; choices: number; skips: number;       // count = prompts answered this session (rounds have no end)
    recap: { choices: number; skips: number; moved: number } | null; // legacy: always null
    quick: string[]; quickIndex: number;
  };
  roundLength: 10;                                       // legacy, for builds before endless rounds
};
type Tier = "S" | "A" | "B" | "C" | "D" | "F";
```

## Fixtures

`ios/SwipeSort/Fixtures/` holds `me.json`, `shelves.json` and one `shelf-<id>.json` per fixture pile in exactly these shapes. The fixture bridge answers calls from them and applies `dispatch` locally just enough for screens to move on (next pair from a fixed list, endlessly).
