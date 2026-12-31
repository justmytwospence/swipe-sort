import type { Metadata } from "next";
import { SOURCE_IDS } from "@/domain/registry";
import { getConfig } from "@/server/config";
import { Attribution } from "@/ui/Attribution";
import "@/ui/public.css";

export const metadata: Metadata = { title: "Copyright and takedown" };
export const dynamic = "force-dynamic";

function contact(): string | null {
  try {
    return getConfig().takedownEmail;
  } catch {
    return null;
  }
}

export default function Copyright() {
  const email = contact();
  return (
    <div className="prose">
      <article className="prose-inner">
        <a className="back" href="/">
          ← SwipeSort
        </a>
        <h1>Copyright and takedown</h1>
        <p className="lede">Where the images come from, and how to ask for one to be removed.</p>

        <h2>Where covers come from</h2>
        <p>
          Book covers shown in SwipeSort, including on shared pile pages, are loaded from <a href="https://hardcover.app">Hardcover</a>&apos;s catalog, where they are uploaded by its users. SwipeSort does not host or re-upload them. SwipeSort is not affiliated with Hardcover.
        </p>
        <p>
          Movie and TV posters come from <a href="https://trakt.tv">Trakt</a>. As Trakt requires, SwipeSort keeps a cached copy of each poster. It is shown to the account that synced it and on the public page of a shared movie or TV pile that includes that title, and only there: the page can only request posters of entries in its own published snapshot. SwipeSort uses Trakt but is not endorsed or certified by Trakt.
        </p>
        <p>
          A template (a pile published for other people to rank) shows the same covers and posters under the same rules, on its page and in the piles people save from it. Book covers still load from Hardcover, and posters from the cached copy.
        </p>
        {SOURCE_IDS.includes("lastfm") && (
          <p>
            The names of artists, albums and tracks in a music library come from Last.fm: <Attribution source="lastfm" />. Its terms don&apos;t cover pictures, so SwipeSort asks for none and shows typeset covers.
          </p>
        )}
        <p>
          Images in imported lists, listening histories included, are links that the person who imported the file chose. They load directly from the sites they point to, only for that person; SwipeSort neither copies nor publishes them, and a shared imported pile, or a template made from one, shows typeset covers instead.
        </p>

        <h2>Request a removal</h2>
        {email ? (
          <>
            <p>
              If you hold rights to a cover image or other content that appears on a SwipeSort page and want it removed, email <a href={`mailto:${email}`}>{email}</a>. Please include:
            </p>
            <ul>
              <li>the address (URL) of the shared page or template, or the title and pile concerned,</li>
              <li>the address of the image, if you can tell us which one,</li>
              <li>who you are and how you hold the rights, and</li>
              <li>a way to reach you.</li>
            </ul>
          </>
        ) : (
          <p className="callout">The operator hasn&apos;t configured a contact yet; sharing is disabled until they do.</p>
        )}

        <h2>What we do</h2>
        <p>
          We remove the image from shared pages, templates and the piles saved from templates by blocking it everywhere on this site (book covers and movie or TV posters alike, including the poster routes, though a copy already cached by a browser can linger for up to a day), and we can revoke an individual share or template so its link stops working. Removing something here does not remove it from Hardcover or Trakt; for that, contact them directly.
        </p>

        <p className="stamp">
          See also the <a href="/privacy">privacy notes</a>.
        </p>
      </article>
    </div>
  );
}
