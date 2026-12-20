"use client";
import { memo, useState, type CSSProperties } from "react";
import type { CoverImage, Entity } from "@/domain/types";

// Flat, dark fallbacks that keep white type readable. Catalog colors are ignored for text backgrounds.
const PALETTE = ["#1f2a44", "#3a2430", "#1d3b34", "#3b2f1d", "#2b2b3d", "#173246", "#40261f", "#26332a"];

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function fallbackColor(title: string, _color?: string | null) {
  void _color;
  return PALETTE[hash(title) % PALETTE.length];
}

type CoverProps = { image: CoverImage | null; title: string; author?: string; width?: number | string; eager?: boolean; className?: string; style?: CSSProperties };

/**
 * One cover (book, poster or imported image) with a typeset fallback; aspect ratio is reserved so
 * layout never jumps. Images are either same-origin (`/api/artwork/:id`, cached provider art) or the
 * https URL from an imported file, loaded straight from its host: never with a referrer, and a broken
 * or blocked image falls back to the typeset title.
 */
export const Cover = memo(function Cover({ image, title, author, width, eager, className, style }: CoverProps) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={`cover ${className ?? ""}`} style={{ width, "--fallback": fallbackColor(title, image?.color), ...style } as CSSProperties} aria-hidden>
      <span className="typeset">
        <b>{title}</b>
        {author ? <i>{author}</i> : null}
      </span>
      {image && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image.url} alt="" loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} draggable={false} />
      ) : null}
    </span>
  );
});

const preloaded = new Set<string>();

/** Start fetching art about to be shown (Quick tier's next items), so it appears with its card. */
export function preloadCover(url: string | null | undefined): void {
  if (!url || typeof Image === "undefined" || preloaded.has(url)) return;
  preloaded.add(url);
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  img.decoding = "async";
  img.src = url;
}

/** A competitor: a single cover; series and custom groups show the first cover with a count badge. */
export const EntityCover = memo(function EntityCover({ entity, width, eager, className, style }: { entity: Pick<Entity, "name" | "authors" | "covers" | "bookIds" | "kind">; width?: number | string; eager?: boolean; className?: string; style?: CSSProperties }) {
  // Books and single items (movies, shows, imported rows) never show a member count.
  if (entity.kind === "book" || entity.kind === "item" || entity.bookIds.length < 2) {
    return <Cover image={entity.covers[0] ?? null} title={entity.name} author={entity.authors[0]} width={width} eager={eager} className={className} style={style} />;
  }
  return (
    <span className={`stack ${className ?? ""}`} style={{ width, ...style }} aria-hidden>
      <Cover image={entity.covers[0] ?? null} title={entity.name} author={entity.authors[0]} eager={eager} />
      <span className="stack-count">{entity.bookIds.length}</span>
    </span>
  );
});
