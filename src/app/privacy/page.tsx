import type { Metadata } from "next";
import { SOURCE_IDS } from "@/domain/registry";
import { Attribution } from "@/ui/Attribution";
import "@/ui/public.css";

export const metadata: Metadata = { title: "Privacy" };

/** Only where the server has a key for it (`domain/gates.ts`). */
const lastfm = SOURCE_IDS.includes("lastfm");

export default function Privacy() {
  return (
    <div className="prose">
      <article className="prose-inner">
        <a className="back" href="/">
          ← SwipeSort
        </a>
        <h1>Privacy</h1>
        <p className="lede">What SwipeSort keeps, why, and how to make it go away.</p>

        <h2>Signing in</h2>
        <p>An account can be opened with a passkey, with Hardcover or with Trakt, and you can add the others later from your Account page. There is no email address and no password.</p>
        <ul>
          <li>
            <b>Passkeys.</b> Your device keeps the private key. SwipeSort stores only each passkey&apos;s public key, an identifier, a use counter and when it was added and last used. A passkey belongs to this site&apos;s address, so it won&apos;t sign you in anywhere else (one made on <code>localhost</code> won&apos;t work on a public address). If a passkey is your only way in and you lose it, the account can&apos;t be recovered: add a second passkey or link a service.
          </li>
          <li>
            <b>Hardcover and Trakt.</b> Each connection is its own OAuth grant, stored encrypted and used only to read your data from that service. SwipeSort keeps the service&apos;s stable account id and your username there so it can recognize you next time; it never matches accounts by name. SwipeSort uses Trakt but is not endorsed or certified by Trakt.
          </li>
        </ul>

        <h2>What we read from Hardcover</h2>
        <p>When you connect Hardcover and allow access, SwipeSort reads:</p>
        <ul>
          <li>your library entries (which books you have and their status),</li>
          <li>your ratings and read dates,</li>
          <li>your lists, and</li>
          <li>public catalog data for those books: titles, authors, series, cover images, page counts and similar.</li>
        </ul>
        <p>We never import your reviews, notes, journals or email address.</p>

        <h2>What we read from Trakt</h2>
        <p>When you connect Trakt, SwipeSort reads your Trakt username and account id, your watch history for movies and episodes, your ratings and your watchlist, plus season details for the shows that appear in them (so it can tell how many episodes have aired). It reads the poster artwork Trakt provides for those titles and keeps a private copy, because Trakt asks apps to cache its images; the copy is shown to you, and on a public page only if you publish a movie or TV pile, or a template made from one, that includes that title.</p>
        <p>SwipeSort only reads from Hardcover and Trakt. It never changes your history, ratings, lists or watchlist there.</p>

        {lastfm && (
          <>
            <h2>What we read from Last.fm</h2>
            <p>
              When you enter a Last.fm username, SwipeSort reads that user&apos;s public listening history: the artist, album and title of each play, when it was, and their MusicBrainz ids. It asks for no pictures, no friends and no sign-in, so it can&apos;t tell whose username it is, and it never changes anything there.
            </p>
            <ul>
              <li>
                <b>The plays themselves</b> are kept only while they are being counted, and the last day&apos;s until the next sync so that none is counted twice. Without another sync they are deleted after a week.
              </li>
              <li>
                <b>What they add up to</b> stays until you disconnect: how often each artist, album and track was played, and when first and last.
              </li>
              <li>
                <b>Your music library</b>, which has those same facts for the rules of your piles, stays with the piles until you delete your SwipeSort data.
              </li>
            </ul>
          </>
        )}

        <h2>Watch status</h2>
        <p>Rules for movie and TV piles use only what Trakt has recorded:</p>
        <ul>
          <li>Watched: at least one recorded play (for a show or season, any of its episodes).</li>
          <li>Unwatched: no recorded plays.</li>
          <li>In progress: started, with at least one aired regular episode still unwatched.</li>
          <li>Caught up: every aired regular episode watched, when that count is known.</li>
          <li>On watchlist and Rated: what your watchlist and ratings say, independent of plays.</li>
        </ul>
        <p>Specials are kept apart and never count towards completion. SwipeSort doesn&apos;t guess that you paused or dropped anything.</p>

        <h2>Imported files</h2>
        <p>
          When you import a CSV, TSV or Excel file, your browser reads it and sends only the columns you map: a name for each row, and optionally a subtitle and an image link. The file itself and every other column stay on your device. Imported piles are private. Image links are loaded straight from the sites they point to whenever the pile is shown, without telling those sites which page you came from; those sites can still see your IP address. That includes the cover art of podcasts, whose links come from their feeds. SwipeSort doesn&apos;t copy those images. An article&apos;s link to the original is kept with it too, for you alone.
        </p>
        <p>
          A listening history, such as the one Spotify lets you download, is added up in your browser. Only the names of the albums, tracks or artists you rank are sent, with a cover link if you map one: not what you played when, how often, or anything else in those files.
        </p>
        <p>
          To recognize the same items in a newer version of a file, your browser turns what identifies each row (an ID, for example) into a code with a secret it keeps to itself, and sends only the code. From a GPS track it sends a name, its distance and climb, and a small outline of its shape; coordinates, times and dates stay in your browser&apos;s memory and are never sent or stored. A link to a trail&apos;s own page, if the file has one, is kept too. Only you see the outline and the link. What you filter by, and the choices you make while importing, also stay in your browser. Signing out erases them from it.
        </p>
        <p>
          If you ask SwipeSort to look up a public blog or podcast feed, our server fetches that one address, passes the text to your browser and keeps neither. The feed&apos;s site sees our server, not you. Addresses that look private to you are never sent. Your browser keeps the titles, authors, dates, lengths and links it read for up to 30 days, with what the site said about that version, so that looking again can be answered with &ldquo;nothing changed&rdquo;. Signing out erases them.
        </p>

        <h2>What we store</h2>
        <p>
          We keep our own copy of the library data above so the app is fast, plus what you create here: piles, your pairwise judgments and tier placements, and any local corrections you make to your library (for example, a book&apos;s form or your own labels). Corrections live only in SwipeSort and are never written back. Everything is stored per account and is not visible to other users. Poster images from Trakt are the one exception: each is cached once on our server, shared by everyone whose library contains that title, and shown only to them, on a public page that includes that title, or in a pile saved from a template that includes it. They aren&apos;t tied to your account.
        </p>
        <p>
          Rank history is reconstructed from your stored decisions using today&apos;s items and starting scores, so it shows how your choices moved the ranking rather than a saved record of past screens. Queued actions may also be held briefly in your browser so they survive a reload; they are cleared when you sign out or another account signs in.
        </p>
        <p>You can save an optional private display name for your account. Without one, SwipeSort uses your linked Hardcover username, then your linked Trakt username, or “Account” if neither is available. Changing it does not change how you sign in. It appears on a public page only if you turn on &ldquo;Show your name&rdquo; when you publish a template, and stays there as it was until you publish a new version or withdraw it.</p>
        <p>Your appearance choice (System, Light or Dark) is saved only in this browser&apos;s local storage. It is never sent to SwipeSort&apos;s servers or tracked.</p>

        <h2>How long we keep it</h2>
        <p>Until you delete it{lastfm && ", apart from the plays read from Last.fm, as described above"}. There is no {lastfm && "other "}automatic expiry and no analytics or advertising profile built from your data.</p>

        <h2>Disconnecting a service</h2>
        <p>
          Disconnecting Hardcover or Trakt stops syncing, deletes the stored grant and asks the service to revoke it. Your piles, judgments and the library copy already here stay, and the service account stays reserved for you, so reconnecting the same account picks up where you left off. You can only disconnect a service when you have another way to sign in.
        </p>
        {lastfm && <p>Disconnecting Last.fm stops syncing and deletes the plays and what they add up to. Your piles, judgments and the music library already here stay.</p>}

        <h2>Sharing</h2>
        <p>
          Nothing is public by default. When you choose to share a pile, you publish an explicit snapshot: a frozen copy exactly as shown in the preview you approve. The link is unguessable and the page asks search engines not to index it. We store only a fingerprint of the link, so we can&apos;t show it to you again; you can replace the link or stop sharing at any time, and the page disappears immediately.
        </p>
        <ul>
          <li>
            <b>Book piles</b> show catalog data (titles, authors, covers) and your SwipeSort ranks or tiers. By default, books that are private or followers-only on Hardcover are left out.
          </li>
          <li>
            <b>Movie and TV piles</b> (movies, shows, seasons and episodes) show titles, release years (for movies and shows), the show name and season and episode numbers (for seasons and episodes), Trakt&apos;s poster images, and your SwipeSort ranks or tiers. They never show when you watched something, how often, your Trakt ratings, your watchlist, your Trakt username or any account id.
          </li>
          {lastfm && (
            <li>
              <b>Music piles</b> show the names of artists, albums and tracks, links to their Last.fm pages, and your SwipeSort ranks or tiers. They never show when or how often you played something, or your Last.fm username.
            </li>
          )}
          <li>
            <b>Imported piles</b> show only the name and subtitle of each row and your ranks or tiers. The image links in your file are never published: the page uses typeset covers instead, and nothing else from your file is included.
          </li>
        </ul>
        <p>
          Shared posters are served by SwipeSort from the same shared cache as your own, and only for entries in the snapshot you published; a poster of a link that was stopped or replaced is not served. Public pages may be cached by browsers for up to a day.
        </p>

        <h2>Templates</h2>
        <p>
          A template publishes the items of a pile, not your ranking of them, so other people can rank them for themselves. It shows a title, a question, optional instructions, and each item&apos;s name, second line and permitted artwork, exactly as in the preview you approve. It never shows your ranks, tiers, comparisons, ratings, dates or account, nor books that are private or followers-only on Hardcover unless you include them. The list can still say something about you: anyone with the link can see all of it. Items are listed in a random order.
        </p>
        <ul>
          <li>
            <b>Making one.</b> The link is unguessable, search engines are asked not to index the page, and we store only a fingerprint of it. A new version keeps the link; people who started an earlier version keep that one. Withdrawing a template, or deleting its pile or your account, ends the link immediately. We keep a withdrawn template&apos;s record, which nobody can open, until you delete the pile or your account. Piles other people already saved from it are theirs and stay.
          </li>
          <li>
            <b>Ranking one.</b> You don&apos;t need an account. Your choices, and a copy of the list, stay in this browser&apos;s local storage until you save them or start over. If you sign in with a service to save, neither we nor the service are told in that step which template it was for. Saving makes a private pile in your account and a private note of which template version it came from, so that saving twice doesn&apos;t make two. Whoever made the template is never told who opened, ranked or saved it, or how many did.
          </li>
        </ul>

        <h2>Deleting your data</h2>
        <p>
          From <a href="/account">Account</a>, &ldquo;Delete my SwipeSort data&rdquo; removes your account, passkeys, piles, judgments, imported items, public links, templates and our copy of your libraries, and asks Hardcover and Trakt to revoke our access. It does not touch anything on Hardcover or Trakt. Shared poster images stay in the cache because they belong to no account. Backups of the database roll off on the provider&apos;s normal retention schedule.
        </p>

        <h2>Hardcover and Trakt</h2>
        <p>
          Book data and cover images come from <a href="https://hardcover.app">Hardcover</a>. Movie and TV data and artwork come from <a href="https://trakt.tv">Trakt</a>. SwipeSort uses Trakt but is not endorsed or certified by Trakt. SwipeSort is an independent project and is not affiliated with, endorsed by or sponsored by Hardcover. Your use of each service is governed by its own terms and privacy policy.
        </p>
        {lastfm && (
          <p>
            Music data: <Attribution source="lastfm" />. SwipeSort is not affiliated with or endorsed by Last.fm.
          </p>
        )}

        <p className="stamp">Questions about copyright or removal requests: see the <a href="/copyright">copyright page</a>.</p>
      </article>
    </div>
  );
}
