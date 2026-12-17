import Link from "next/link";
import "@/ui/public.css";

export const metadata = { title: "Nothing here", robots: { index: false, follow: false } };

export default function NotFound() {
  return (
    <div className="public">
      <main className="pub-page nf">
        <p className="eyebrow">404</p>
        <h1 className="pub-h1 serif">Nothing here</h1>
        <p className="pub-q serif">This page doesn&apos;t exist, or it was taken down.</p>
        <p>
          <Link className="btn primary" href="/">
            Back to SwipeSort
          </Link>
        </p>
      </main>
    </div>
  );
}
