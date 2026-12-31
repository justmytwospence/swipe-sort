# SwipeSort

[![ci](https://github.com/justmytwospence/swipe-sort/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/justmytwospence/swipe-sort/actions/workflows/ci.yml) · [swipesort.net](https://swipesort.net)

Compare two at a time to rank books, movies, TV shows and your own lists. SwipeSort shows you two items, learns your ordering from what you pick, and turns it into a ranking or tier list you can refine and group into piles (best sci-fi, favorite comfort reads, every season of a show, ...). Any pile can optionally be published as a frozen, shareable page, or as a template that other people rank for themselves.

Where the items come from:

- **Books** from your [Hardcover](https://hardcover.app) library.
- **Movies and TV** (whole shows, seasons or episodes) from your [Trakt](https://trakt.tv) history, ratings and watchlist.
- **Music** (albums, tracks or artists) from your Spotify streaming history or a spreadsheet, or from [Last.fm](#lastfm) where the server has a key for it.
- **Anything else** from a CSV, TSV or Excel (.xlsx) file: map a name column, and optionally a subtitle and an image link. No service connection needed.

SwipeSort is an independent project and is not affiliated with Hardcover. SwipeSort uses Trakt but is not endorsed or certified by Trakt. It only reads from these services and never changes anything there.

Source: <https://github.com/justmytwospence/swipe-sort>.

## Appearance and Methodology

- **Appearance**: Account → Appearance offers System (the default, which follows the device's light or dark setting live), Light and Dark; the signed-out page has the same choice as a compact Theme select. The choice is kept only in this browser's local storage (`swipesort:theme`), never on the server, and a small inline script applies it before first paint. Every route, including public share pages, follows it.
- **Methodology**: `/methodology` explains how comparisons become a ranking and where it is uncertain. It is linked from Account, the signed-out page's footer, public share pages and each chart's About dialog.

## Stack

Next.js 16 (App Router) · React 19 · TypeScript · Postgres (Neon in production) · pnpm · Vitest. Provider sign-in is OAuth 2 via `oauth4webapi` (Trakt with PKCE, no client secret); passkeys via SimpleWebAuthn. File import parses in the browser with Papa Parse and `read-excel-file`.

## Accounts and sign-in

An account starts with any one of: a passkey, Hardcover or Trakt. More sign-in methods (another passkey, the other service) can be added from Account. There are no email addresses or passwords, and accounts are never merged by username: a service account belongs to whichever SwipeSort account first connected it.

- **Passkeys** are discoverable credentials bound to the hostname of `APP_ORIGIN` (the WebAuthn relying-party ID). A passkey made on `localhost` only works on `localhost`; before moving to another address, link Hardcover or Trakt so you can still sign in. Only public keys are stored. A lost sole passkey can't be recovered, so keep a second passkey or a linked service.
- **Disconnecting** a service stops its sync, deletes the stored grant and revokes it (best effort). Piles, judgments and the library copy stay, and the service account stays reserved for this SwipeSort account, so reconnecting the same account resumes. The last way to sign in can't be removed.
- **Deleting** the account (Account page, `DELETE /api/account`) revokes both grants (best effort) and removes everything the account owns.

## Local development

```sh
pnpm install
cp .env.example .env.local   # then fill it in
pnpm db:migrate
pnpm dev
```

1. `APP_ORIGIN` and `TOKEN_KEY` are required (generate `TOKEN_KEY` with `openssl rand -base64 32`). Every provider is optional: with none configured you can still sign in with a passkey and import files.
2. Hardcover (optional): register a developer app at <https://hardcover.app/account/developer-apps/new> as a **confidential web app**, redirect URI `$APP_ORIGIN/api/auth/callback` (locally `http://localhost:3000/api/auth/callback`), scopes `read:me:content read:library read:lists read:catalog:data`. Set `HARDCOVER_CLIENT_ID` and `HARDCOVER_CLIENT_SECRET` together.
3. Trakt (optional): see [Registering a Trakt app](#registering-a-trakt-app) and set `TRAKT_CLIENT_ID`.
4. Provide a database: a local Postgres or a Neon dev branch. Set `DATABASE_URL` (and `DATABASE_URL_UNPOOLED` for migrations).
5. Optional: set `TAKEDOWN_EMAIL`. Public sharing stays disabled until a copyright contact is configured.

## Registering a Trakt app

Trakt powers movies and TV. Read Trakt's [app registration guide](https://developer.trakt.tv/docs/create-an-app) and [API use policy](https://developer.trakt.tv/docs/api-use-policy) first; the operator does this by hand (SwipeSort never registers or subscribes anything for you).

1. Prerequisites: a Trakt account linked to a **verified GitHub account** (connected once from the Developer panel). Trakt's terms also ask app owners to watch the [trakt/trakt-api](https://github.com/trakt/trakt-api) repository on GitHub for API announcements.
2. Create a new API app at <https://developer.trakt.tv/apps>. For this Mac: name `SwipeSort Local`, redirect URI exactly `http://localhost:3000/api/auth/trakt/callback` (for another origin, `$APP_ORIGIN/api/auth/trakt/callback`). SwipeSort asks for no extra permissions (no check-in or scrobble).
3. The app starts in **Development**: it works on localhost for you and up to 16 people you invite in Trakt. Making it available to anyone else needs Trakt's **production review**, which also requires an HTTPS origin. Nothing in this repository requests that review.
4. Copy the app's **Client ID** exactly as Trakt shows it (it is public; keep its letter case). SwipeSort accepts 16 to 128 letters, digits, `-` and `_`, the same check the server applies. It uses PKCE and never needs the client secret, so don't store it anywhere.
5. Locally on a Mac, put the client ID on the first line of `~/Library/Application Support/Bookswipe/trakt-client-id` (a plain file you own; not a secret). Elsewhere, set `TRAKT_CLIENT_ID`. Restart SwipeSort after setting it. Without it, Trakt stays switched off (Account shows it as not configured on this server) and everything else keeps working.
6. Already using SwipeSort with Hardcover? Don't sign out or start a new account: open **Account → Connections → Connect Trakt** (Library and New pile link there too) and approve SwipeSort on Trakt. Movies and TV join the same account, next to your books. If SwipeSort asks you to verify your sign-in first, do it right there, then press Connect Trakt again.

SwipeSort reads `users/settings`, movie and episode history, ratings, the watchlists and season details for the shows involved; it never writes to Trakt. Poster artwork is cached per account in the database, as Trakt's [image guidelines](https://developer.trakt.tv/docs/images) require, and served to that account through `/api/artwork/:id` (and, for titles in a shared movie or TV pile, on its public page through `/api/share/:token/artwork/:entry`, or for a template's through `/api/template/:token/artwork/:image`). Show the notice "SwipeSort uses Trakt but is not endorsed or certified by Trakt" wherever Trakt data appears.

## Last.fm

Set `LASTFM_API_KEY` (from <https://www.last.fm/api/account/create>), when building and when running, to rank artists, albums and tracks from a Last.fm listening history: it adds a connection by username on Account, a Music tab in Library and the pile types. Without it there is no connection, tab, pile type or route for it, no page mentions it and nothing calls Last.fm (`src/domain/gates.ts`). The key stays on the server. Removed again, the Last.fm piles are hidden and their public pages stop; the rows stay in the database. Listening histories as files (Music, below) need no key.

SwipeSort keeps to these limits from the [API terms](https://www.last.fm/api/tos), for everyone on the server together (`src/server/lastfm.ts`, `db/013_lastfm_usage.sql`):

- **Requests**: at most 600 in any five minutes (2 a second on average) and 50,000 per calendar month (UTC), counted before each one is sent. At a limit an import waits where it is; when the month is used up, Account says when it resets.
- **Storage**: at most 50 MB of Last.fm data: plays, totals and library rows, without indexes. An import that would pass it stops and says so.
- **Retention**: single plays are kept for the window being read and the day before it, and dropped once an account hasn't synced for a week. Dropping happens when anyone starts a sync, so a server nobody uses, or one whose key was removed, keeps them until then.
- **Credit**: "Powered by AudioScrobbler and Last.fm", linked, with links to the user and catalogue pages, wherever its data is.
- **Images**: none. The terms don't license them, so SwipeSort asks for none and sets typeset covers.

Whoever sets the key answers for the rest of the terms:

- Each database counts only its own requests and storage. Staging, production and a laptop using one key could pass the limits together, so watch the total: `SELECT to_timestamp(start), requests FROM lastfm_usage WHERE period = 'month'`.
- The terms ask for an active Pro account, and for Last.fm's agreement to commercial use.
- They allow data to be cached only temporarily. Totals stay until someone disconnects, and titles, play counts and dates in the library stay with its piles, also after that, until the account is deleted. Whether that is acceptable, and whether a published pile may show its titles, is for you to settle with Last.fm.
- Ask Last.fm for higher limits before many people connect: a history of 100,000 plays takes 500 requests or more.

How it works: **Account → Connections** takes a public username, which is never a way to sign in. A sync (`src/server/lastfm.ts`) reads one page of plays per request, in windows of 180 days up to a time fixed when it starts, and adds each page to the account's totals in the transaction that moves its cursor, so it can stop anywhere and never counts a page twice. A refresh goes back 24 hours for plays that were sent late, comparing them with the ones it kept; if those have been dropped, that day is taken out of the totals first and counted again. Plays that arrive later than that, and ones deleted on Last.fm, are only noticed after disconnecting and connecting again. An item is known by its MusicBrainz id, or else by artist and title (and album, for a track); one that reads the same with and without an id is kept twice, marked "Possible duplicate" (`src/domain/music.ts`). Release years aren't in the history, so they are unknown.

## Choosing items by hand

New pile and Edit pile have a By rules / By hand switch. By hand puts the library's covers on the page to scroll, search and tap (`src/ui/PilePicker.tsx`), and saves a frozen pile of exactly those items. Switching back restores the rules, and switching again the picks.

## Importing files

New pile → Import file accepts UTF-8 `.csv` and `.tsv` and the first sheet of an `.xlsx` workbook (save legacy `.xls` as `.xlsx`), up to 5 MB, 100 columns and 5,000 rows (password-protected workbooks and workbooks over 32 MB unpacked are refused; formulas are never evaluated and external links never loaded). The browser parses the file; only the mapped fields of each row travel to the server: a name (required), a subtitle and an https image link (both optional, at most 200 and 1,024 characters). Blank rows are ignored, duplicate titles are kept as separate items, and rows with a missing name or an invalid image link are listed and left out. Each import becomes a private, frozen pile; deleting the last pile made from a file deletes its rows. Image links load straight from their hosts with no referrer and are never proxied or copied.

**Updating a pile.** Edit pile → Update from file reads a newer version of the file and shows what was added, renamed and removed before changing anything. Items are matched by a key per row, never by position: the browser makes it from an ID column (or whatever identifies the row for that kind of file) with a random secret that stays in its IndexedDB, so the server never sees the ID (`src/client/importIdentity.ts`). An item keeps its local id, so its comparisons, tiers and places stay; one that is gone is only hidden and gets them back if it returns. On a device without the secret (another browser, or after signing out) you match the items once by hand. Other piles made from the same import get their own copy first and don't change.

**What only you see.** A row can also carry a link to the original or the outline of a route (`src/domain/itemDetails.ts`, `media_items.details`). They are checked on the way in (a public page without tracking parameters or anything that looks like a token; at most 64 points in a 100 by 100 box, with nothing to say where it is), shown only to the pile's owner, and are in no share or template. Outlines are drawn as covers by `GET /api/artwork/:id`.

**Kinds of file.** Import file has readers for particular subjects (`src/client/importAdapters.ts`), each with its own columns and filters. Facts used only to filter stay in the browser.

| Kind | Reads |
|---|---|
| Sports teams | A roster: team, city, league, season, division and an optional Team ID. Each season is its own pile; one that is over needs a confirmation to change. NBA 2025-26 is built in (`src/domain/rosters`). |
| Restaurants | Several place lists at once, as sheets or GeoJSON: one item per place, matched by place ID or by name and address. Unsure pairs are yours to join. A saved place doesn't count as visited. |
| Beer | A check-in export or tasting log (up to 50,000 rows and 20 MB): one item per beer, by beer ID or by brewery, name and variant. |
| Wine | A cellar list or tasting log: one item per wine and vintage, with tasted and in-the-cellar filters. |
| Trails and hikes | GPX files (up to 25 MB each) and sheets: each trail once, or each recorded outing. Tracks of the same shape are offered as one trail; rows with one Trail ID are one without asking. |
| Blogs and articles | OPML, saved RSS or Atom files and lists of saved articles as sheets: feeds, or articles with their publication, author, date and a link to the original. An article in a list and in a feed is one item only when the address is the same. |
| Podcasts | OPML, saved feeds and a listening history as a sheet: shows, or episodes with their show, publication date and length. A show stays known by its address in the list, never by `podcast:guid`, so reading its feed doesn't make it another one. Subscribing doesn't count as listening, an unknown status is not "unplayed", and a history row whose title fits several episodes stays an item of its own. |
| Music | Spotify's streaming history (its .json files, up to 50 MB each, extended or not) and sheets of plays or of a collection (up to 50,000 rows and 20 MB): albums, tracks or artists. Podcasts and streams under 30 seconds are skipped, and a play in two files counts once. Versions stay apart, and look-alikes are yours to join. Plays and dates only filter and stay on the device. |

**Trails.** Points and times stay in memory: what leaves the browser is a name, a subtitle, an outline and a link, and a route's identity is a SHA-256 digest before anything is kept in IndexedDB. Distance and gain can be corrected in the preview; corrections are kept in metric with the other choices and apply again to a newer file. A sheet can map a Trail ID, a Link and a List (a filter). AllTrails, per [its help page](https://support.alltrails.com/hc/en-us/articles/37230403315476-Downloading-and-exporting-files-from-AllTrails) as of 2026-12-21: anyone can export their own activities from the website in several formats, and Plus or Peak is needed for verified routes and for exporting in the app. No real AllTrails file has been tested; the reader follows the GPX 1.1 format.

**Looking up a feed.** For feeds and podcasts you can also have the server read one public feed at a time (`POST /api/feeds`, `src/server/feed-fetch.ts`). It refuses addresses that look private, resolves and checks every hop against private networks and connects to exactly the address it checked, follows at most 3 redirects, stops at 20 MB or 10 seconds, and stores and logs nothing. Show notes and article text are dropped before the answer, which can't be over 4 MB on Vercel. Redirects to an address that looks private are refused too. The browser keeps what it read of a feed (titles, authors, dates, lengths and links, never its text) with the feed's `ETag` and `Last-Modified` for up to 30 days and 100 feeds (`src/client/feedCache.ts`), so a refresh can be a 304; they are sent only to the exact address that gave them, and signing out clears them. Each feed has its own row: read when you ask, refreshed in place, and retried there when it fails, without holding up the others. Podcast art comes from the feed (`itunes:image`, or the channel's image; https only) and loads from its host like any image link; audio is never requested. Updating such a pile keeps items the feed no longer lists unless you untick "Keep items that aren't in this file". A feed that has moved on completely still adds to its pile; this device remembers which feeds that was.

## Templates

A share shows how its creator ranked a pile; a template hides that and asks everyone else. In a pile, open the menu next to Compare (or the palette) → **Make template…**: review the title, question, instructions, item names and second lines, remove items, fix the ones flagged as missing a name or looking the same, and publish. It takes 2 to 500 items, only the pile's active members, and the same copyright contact as sharing. Your display name is shown only if you turn that on.

- **The link** (`/t/<token>`) is unlisted. A new version keeps it, and anyone part way through an earlier version finishes that one. Withdrawing ends it for good, as does deleting the pile or the account; publishing again makes a new link. Only a hash of the token is stored, so a lost link can't be shown again.
- **Ranking one** needs no account. It runs in the browser with the usual engine, each person is asked different pairs, and progress stays in local storage per template version until it is saved or started over.
- **Saving** signs in with a passkey on the page, or with Hardcover or Trakt (which come back to the fixed `/t/save`; the token is never part of a sign-in), and makes a private, frozen, imported-style pile with every choice made so far. Saving again finds the same pile. The creator is told nothing.

## Running against real Hardcover (and Trakt) on a Mac

For using SwipeSort with your own libraries on this machine: a production build served only on `http://localhost:3000`, with a private PostgreSQL 17 cluster in `~/Library/Application Support/Bookswipe` (Unix socket only, no TCP port). The storage names (that directory, the `bookswipe` database and IndexedDB, the `bs_*` cookies and the Bitwarden item `BookswipeLocal`) keep their original names so existing data, sessions and grants carry over.

Prerequisites: `brew install postgresql@17` (it does not need to be on `PATH` or running as a service), Node 24, pnpm, and Bitwarden Agent Access (`aac-touchid`).

1. Register a Hardcover developer app at <https://hardcover.app/account/developer-apps/new>: confidential web app, home `http://localhost:3000`, redirect URI `http://localhost:3000/api/auth/callback`, scopes `read:me:content read:library read:lists read:catalog:data`. (An app registered earlier as `Bookswipe Local` keeps working; there is no need to rename it.)
2. In Bitwarden, keep a login named `BookswipeLocal` whose password is 64 random letters and digits (the grant-encryption key material) and with hidden custom fields `HARDCOVER_CLIENT_ID` and `HARDCOVER_CLIENT_SECRET`. Never change that password while the cluster holds data: saved grants become unreadable and you have to sign in again. If several items match the name, put the item id (not a secret) in `~/Library/Application Support/Bookswipe/vault-item`.
3. Optional Trakt: register the app as described above (redirect URI exactly `http://localhost:3000/api/auth/trakt/callback`) and put its client ID in `~/Library/Application Support/Bookswipe/trakt-client-id`. Once the server is running, connect it from Account → Connections → Connect Trakt.
4. Build and run:

```sh
pnpm build
bash scripts/local.sh start    # creates the database on first run, migrates, asks Touch ID for the credentials
```

Other commands: `bash scripts/local.sh status` (database state and counts, no personal data), `bash scripts/local.sh prepare` (database and migrations only), and to shut down, stop the web server (Ctrl-C) and then `bash scripts/local.sh stop`. After a code change: stop the server, `pnpm build`, `bash scripts/local.sh start`.

Deleting `~/Library/Application Support/Bookswipe` deletes your local piles and rankings. Public sharing stays disabled because no takedown contact is set. Don't run `pnpm test:app` at the same time: both use the same cookie names on localhost.

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | Next dev server |
| `pnpm build` / `pnpm start` | Production build and server |
| `pnpm typecheck` | `next typegen` then `tsc --noEmit` |
| `pnpm test` | Vitest suite |
| `pnpm bench` | Ranking-quality benchmark of the model and scheduler on simulated readers |
| `pnpm db:migrate` | Apply pending SQL migrations from `db/` (uses `DATABASE_URL_UNPOOLED`, falling back to `DATABASE_URL`) |
| `pnpm test:app` | Runs the real app against an in-memory database and stub Hardcover and Trakt servers on loopback, so you can click through it in a browser without any credentials. `kill -USR1 <pid>` (the pid it prints) takes the app server down and `kill -USR2` brings it back with the same database, to test going offline |
| `pnpm tsx scripts/block-cover.ts <image-url>` | Operator tool: block a cover image on all shared pages, templates and piles saved from them |
| `pnpm tsx scripts/ios-icons.ts <dir>` | Render the iOS app icons (production and staging) from the web icon into `<dir>` |

## Deploying (Vercel + Neon)

Production is `https://swipesort.net` (`www` redirects to it). Staging is `https://staging.swipesort.net` (Vercel Preview, branch `dev`): public so the staging iOS app and Apple's domain association checks can reach it, but marked `noindex` and labelled "Staging" by the wordmark. Its data, encryption key and OAuth apps are separate from production.

Releases go through Git. The Vercel project is connected to the repository and deploys exactly two branches:

- **`dev` → staging.** Feature branches are cut from `dev` and merged into it by pull request (squash or rebase; no merge commits). Every push to `dev` builds a Preview deployment, served at `staging.swipesort.net`.
- **`main` → production.** Release by fast-forwarding `main` to a `dev` commit whose CI is green: `git push origin dev:main`. `main` and `dev` never diverge.
- **CI** (`.github/workflows/ci.yml`) runs typecheck, tests and build on every pull request and push to `main` or `dev`; both branches require it. Other branches never deploy (`vercel.json` `git.deploymentEnabled`).

- **Pick the public origin once.** Passkeys are bound to the hostname of `APP_ORIGIN`, so moving to another address later strands every account whose only sign-in is a passkey. Register each provider's OAuth client against that exact origin.
- **Keep Preview and Production fully separate:** their own Neon database, their own `TOKEN_KEY` (never reused or copied between environments or from a local install) and their own OAuth clients with their own redirect URIs. Never copy a local database, sessions, passkeys or grants into either.
- **Staging is public but separate.** Vercel's Standard Protection covers `*.vercel.app` deployment URLs; custom domains like `staging.swipesort.net` are reachable without a Vercel login. Staging has its own database, `TOKEN_KEY`, Hardcover app and redirect URIs.
- Set the variables from `.env.example` per environment in Vercel: `APP_ORIGIN`, `DATABASE_URL` (pooled), `DATABASE_URL_UNPOOLED`, `TOKEN_KEY`, and for each provider `HARDCOVER_CLIENT_ID` with `HARDCOVER_CLIENT_SECRET`, `TRAKT_CLIENT_ID` and, for music, `LASTFM_API_KEY`. Leave `TAKEDOWN_EMAIL` unset until a real, monitored inbox exists; public pile sharing stays off until then.
- **Build guard.** `pnpm build` first runs `scripts/check-deployment.ts`. Locally it does nothing. On Vercel it stops the build unless `APP_ORIGIN` is a bare `https://` origin, `DATABASE_URL` is a remote Postgres URL with `sslmode=require`, `TOKEN_KEY` is 32 base64 bytes, the provider settings are well formed and no test stub flag is set. A **Production** build also needs both Hardcover and Trakt configured and `SWIPESORT_RELEASE_READY=1`.
- **`SWIPESORT_RELEASE_READY`** is a manual release gate. Set it in Production only once the acceptance checklist below has passed against a Preview. It only guards builds: aliasing an existing Preview deployment to the production address skips it, so never promote a staging deployment. Build Production from source with Production settings.
- **Migrations** run inside the Vercel build: `pnpm vercel-build` is the deployment check, then `scripts/migrate.ts` against that environment's `DATABASE_URL_UNPOOLED`, then `next build`. So merging to `dev` migrates staging and releasing migrates production. They are additive and serialized by an advisory lock; a failed migration fails the build and leaves the previous deployment serving. To run one by hand: `vercel env run -e <preview|production> -- pnpm db:migrate`.
- **Smoke check** after each deployment: `/`, `/privacy`, `/copyright` and `/methodology` return 200, and signed-out `/api/me` returns 401 with `Cache-Control: private, no-store`.
- Trakt launches in two stages. Trakt only lets an app in Development be used by its owner and up to 16 invited users, and its production request needs a public HTTPS site, a privacy policy link and the "uses Trakt but is not endorsed or certified by Trakt" notice (on `/privacy`). So Production first ships with the Development client ID; once Trakt grants a Production app, add the production redirect URI to it, replace Production `TRAKT_CLIENT_ID` and redeploy.
- **Rollback:** `vercel rollback` to the previous Production deployment for an immediate fix, then revert the change on `dev` and release again so `main` matches what's live. Migrations are additive, so the previous build keeps working against the newer schema.

## iOS app (TestFlight)

The iOS app (`ios/`) is a SwiftUI app whose main screens get their data and actions from a hidden web view on `/native/bridge` (`src/native/bridge.ts`, contract in `docs/native-bridge.md`); other pages open in web views of the deployed site, so web changes reach it on next launch without a new build. There are two apps: **SwipeSort Staging** (`net.swipesort.app.staging`, loads `staging.swipesort.net`) and **SwipeSort** (`net.swipesort.app`, loads `swipesort.net`), built from one Xcode target with the `Staging` and `Release` configurations.

- **Builds are automatic.** `.github/workflows/ios.yml` runs on a macOS runner when native files change (`ios/`, `package.json`, `Gemfile*`): a push to `dev` uploads a Staging build to TestFlight and a release to `main` a SwipeSort build. Pull requests into `dev` only build for the simulator and run the UI tests. Run it by hand from the Actions tab (`workflow_dispatch`). The build number is TestFlight's latest + 1 and the version is `package.json`'s.
- **No Xcode or certificates needed.** CI signs with fastlane match and uploads with the App Store Connect API key (secrets listed in `docs/platforms.md`). Each app's internal TestFlight group "Internal" gets every build once Apple has processed it (usually a few minutes after the workflow ends).
- **Locally** (with Xcode 27): open `ios/SwipeSort.xcodeproj` and run the `SwipeSort` scheme against `PORT=3111 pnpm test:app`.

How the shell, sign-in handoff and build configurations fit together: `docs/platforms.md` ("Native layer", "Native builds").

## Manual acceptance checklist (real account)

Run against a preview deployment with your own accounts.

- [ ] Sign in with Hardcover; the consent screen lists only read scopes.
- [ ] The library import completes and the book count matches Hardcover.
- [ ] Create a pile from a template; play a dozen pairs with keyboard and touch; undo works.
- [ ] Quick tier placement works; ranking and tier views agree with your choices.
- [ ] Reload mid-round: nothing is lost; go offline and online: queued actions flush.
- [ ] Sync now picks up a book added on Hardcover.
- [ ] Add a passkey on Account, sign out, sign back in with it.
- [ ] Connect Trakt; movies and TV appear in Library; make a Movies pile and a TV pile (shows, seasons and episodes).
- [ ] Import a CSV and an .xlsx file; the preview matches the file; the pile opens in Ranking.
- [ ] Share preview shows exactly what the public page shows; private or followers-only books are omitted by default. Movie, TV and imported shares show the same fields in the preview and on the page, and their posters load.
- [ ] Publish, open the link in a private window, then update the snapshot, replace the link (old link 404s) and stop sharing (link 404s).
- [ ] Make a template from a pile, open its link in a private window, compare a few, reload and resume, then save with a passkey; the new pile has your choices. Withdraw it: the link says it isn't available and the saved pile stays.
- [ ] Disconnect a service and reconnect it: piles and rankings are unchanged.
- [ ] Delete my SwipeSort data removes everything; the app can no longer sign you in without a fresh grant.

## Backups and data deletion

Neon point-in-time recovery is the backup mechanism; set its retention window deliberately and note that deleted data persists in backups until that window passes. User-initiated deletion is `DELETE /api/account` (Account page): it removes the account's passkeys, piles, judgments, shares, templates, imported items and library copies and revokes the Hardcover and Trakt grants. Trakt posters live in the shared `artwork_cache` (one copy per image URL, capped at 200 MB in total, served only to owners of a matching row or through a published share or template that includes the title); they belong to no account and are not removed with one.

## Takedown procedure (operator)

1. Receive a request at `TAKEDOWN_EMAIL`.
2. Block the cover image everywhere: `pnpm tsx scripts/block-cover.ts <image-url> [reason]` (the Trakt poster URL works the same way). Blocked covers and posters are dropped from shared pages and templates at render time, and the poster routes 404 for them, also in piles already saved from a template.
3. To revoke a specific share: `DELETE FROM shares WHERE shelf_id = '<id>'`. For a template: `UPDATE pile_templates SET withdrawn_at = now() WHERE shelf_id = '<id>'`. The link stops working immediately.
4. Reply to the requester.

## Architecture

- **Event-sourced piles.** A pile is an append-only log of actions (choices, ties, skips, exclusions, tier placements, edits). Rankings, tiers and the next prompt are projections replayed from the log, so undo is an event and clients can queue actions safely and retry idempotently.
- **One typed pipeline.** Each pile compares one unit, fixed at creation: books, movies, TV shows, seasons, episodes or imported items. Books keep their Hardcover library and keys (`b:`, `s:`, `g:`); everything else is a local media item keyed `m:<id>`. The ranking engine never sees the difference.
- **Sources and units.** `src/domain/registry-data.ts` declares every unit (words, rule fields, parent, Library tab) and every source (units it brings, how it connects); types, copy, pickers and tabs derive from it. `src/server/sources.ts` and `src/client/sources.ts` attach what each source does: report its connection, sync, find artwork, sign in. A source marked `gated` is in none of it until `src/domain/gates.ts` opens it.
- **Model.** Each item gets a latent quality score. Choices and ties are modeled with an ordered-logistic likelihood; the posterior is a Gaussian fit by Laplace approximation, giving a score and an uncertainty per item.
- **Scheduler.** The next pair is chosen by expected information gain under that posterior, so early choices separate items quickly and later ones settle close calls.
- **Benchmark.** `pnpm bench` simulates readers with known preferences and reports how fast the ranking converges, for tuning the model and scheduler.
- **Sharing.** Publishing builds an allowlisted payload (catalog fields plus ranks or tiers), the preview digest must match at publish time, and only a hash of the link token is stored. Books, movies, TV (shows, seasons, episodes) and imported piles can all be published, each with its own per-unit allowlist; the payload carries opaque poster ids, never an image URL, and the ids map to Trakt artwork in a server-only `shares.artwork` column. `GET /api/share/:token/artwork/:entry` serves only posters of that link's snapshot (never a URL from the request), from `artwork_cache`, with `Cache-Control: public, max-age=86400`. Imported piles publish without images.
- **Templates.** `src/domain/pile-template.ts` is the whole public payload (labels, opaque ids and nothing about the creator's ranking) and what a guest may send back. `pile_templates` holds the hashed token, `pile_template_versions` immutable versions with server-only maps from entry ids to item keys and from image ids to artwork, and `pile_template_claims` who saved what. Entry ids are random, carry over between versions and give the stored order. Guests rank in `src/client/guest.ts`, a local store with a pile's round and engine logic; `claimTemplate` checks their whole log against the version before writing it as a pile. Trakt posters come from `artwork_cache`; a book cover is a redirect to Hardcover, never a copy. Imported images are never published.
