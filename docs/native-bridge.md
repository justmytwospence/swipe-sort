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
| `shelves` | `{}` | `ShelfSummary[]` (also starts pushing `shelves`) |
| `openShelf` | `{id}` | `ShelfView` (and starts pushing `shelf` for that id) |
| `closeShelf` | `{id}` | `null` (stops pushing it) |
| `dispatch` | `{id, action}` | `true` when accepted locally, `false` otherwise |
| `startRound` | `{id, request}` | `null`; request is `RoundRequest` (`{goal:"continue"\|"top"\|"focus"\|"quick", focus?, topN?, fresh?}`) |
| `quickSkip` | `{id}` | `null` |
| `undo` | `{id}` | `true` if something was undone |
| `reloadShelf` | `{id}` | `null` |
| `sync` | `{provider:"hardcover"\|"trakt", start:boolean}` | `null` |
| `signIn` | `{provider}` | `"signedIn"` \| `"cancelled"` \| `"failed"` |
| `link` | `{provider}` | `"linked"` \| `"cancelled"` \| `"failed"` |
| `passkey` | `{purpose:"login"\|"create"\|"add"}` | `"ok"` \| `"cancelled"` \| error code string |
| `signOut` | `{}` | `null` |
| `setDisplayName` | `{name: string \| null}` | `null` |

`action` is the web `Action` union: `{t:"judge",a,b,r:"a"|"b"|"tie"}`, `{t:"skip",a,b}`, `{t:"skipSide",key,other}`, `{t:"exclude",keys}`, `{t:"restore",keys}`, `{t:"tier",keys,tier:"S"|"A"|"B"|"C"|"D"|"F"|null,before:key|null}`, `{t:"place",keys,position}` (1-based).

## Pushes (page → native)

- `{type:"me", me: Me | null}` whenever the account changes.
- `{type:"shelves", shelves: ShelfSummary[]}` whenever the list reloads.
- `{type:"shelf", id, view: ShelfView}` whenever an open pile's snapshot changes (every local action, ack, recompute).
- `{type:"sync", provider, running:boolean, fetched:number|null, error:string|null}`.
- Native services, which expect a reply: `{type:"haptic", kind:"select"|"success"|"warning"|"impact"}` → `null`; `{type:"share", title?, text?, url}` → `"shared"|"cancelled"`; `{type:"authSession", url, scheme}` → `{url}` or `{cancelled:true}`; `{type:"theme", theme:"light"|"dark"}` → `null`.

## Shapes

```ts
type Me = {
  account: { id: string; username: string; displayName: string | null; recentAuth: boolean };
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
  thinking: boolean; canUndo: boolean;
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
    count: number; choices: number; skips: number;       // count = prompts answered this round (of 10)
    recap: { choices: number; skips: number; moved: number } | null;
    quick: string[]; quickIndex: number;
  };
  roundLength: 10;
};
type Tier = "S" | "A" | "B" | "C" | "D" | "F";
```

## Fixtures

`ios/SwipeSort/Fixtures/` holds `me.json`, `shelves.json` and one `shelf-<id>.json` per fixture pile in exactly these shapes. The fixture bridge answers calls from them and applies `dispatch` locally just enough for screens to move on (next pair from a fixed list, recap after 10).
