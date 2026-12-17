import Link from "next/link";

/** The SwipeSort mark: two unequal parallel strokes, a choice between two. */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden focusable="false">
      <rect x="3" y="3" width="5" height="14" rx="1" fill="var(--accent)" />
      <rect x="11" y="7" width="5" height="10" rx="1" fill="var(--accent)" />
    </svg>
  );
}

export function Wordmark({ href = "/", className = "" }: { href?: string; className?: string }) {
  return (
    <Link href={href} className={`wordmark ${className}`} aria-label="SwipeSort home">
      <Mark />
      <span className="wordmark-text">SwipeSort</span>
    </Link>
  );
}
