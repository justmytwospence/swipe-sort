import Link from "next/link";
import { MARK_BAR, MARK_DOT, MARK_ROWS } from "./sortMark";

export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="var(--accent)" aria-hidden focusable="false">
      {MARK_ROWS.map(({ y, width }) => (
        <g key={y}>
          <circle cx={MARK_DOT.x} cy={y} r={MARK_DOT.radius} />
          <rect x={MARK_BAR.x} y={y - MARK_BAR.height / 2} width={width} height={MARK_BAR.height} rx={MARK_BAR.radius} />
        </g>
      ))}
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
