import "./public.css";

/** A withdrawn template, a deleted one and a link that never was look the same. */
export function TemplateGone() {
  return (
    <div className="public">
      <main className="pub-page nf">
        <h1 className="pub-h1">This template isn&apos;t available</h1>
        <p className="pub-q">Whoever made it withdrew it, or the link is incomplete. It can&apos;t be started or saved any more. Piles already saved from it are not affected.</p>
        <a className="btn primary" href="/">
          Go to SwipeSort
        </a>
      </main>
    </div>
  );
}
