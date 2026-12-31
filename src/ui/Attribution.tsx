import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import type { MediaItem } from "@/domain/media";
import { sourceLink, sourceSpec, type SourceId } from "@/domain/registry";

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer noopener">
    {children}
  </a>
);

/** A source's credit, linked when the source asks for that (`links` in the registry); plain text otherwise. */
export function Attribution({ source, username }: { source: SourceId; username?: string | null }) {
  const { attribution, label } = sourceSpec(source);
  const home = sourceLink(source, "home");
  const user = username ? sourceLink(source, "user", { user: username }) : null;
  if (!attribution || !home) return attribution ?? null;
  return (
    <>
      <Out href={home}>{attribution}</Out>
      {user && (
        <>
          {" · "}
          <Out href={user}>
            {username} on {label}
          </Out>
        </>
      )}
    </>
  );
}

/** An item's own page at its source, when it has one that must be linked. */
export function ItemLink({ item, className }: { item: MediaItem; className?: string }) {
  if (item.originalUrl)
    return (
      <a className={className} href={item.originalUrl} target="_blank" rel="noreferrer noopener" referrerPolicy="no-referrer">
        Read original <ExternalLink size={12} aria-hidden />
      </a>
    );
  const href = sourceLink(item.source, item.unit, { artist: item.show?.name ?? item.title, title: item.title });
  return (
    href && (
      <a className={className} href={href} target="_blank" rel="noreferrer noopener">
        {sourceSpec(item.source).label} <ExternalLink size={12} aria-hidden />
      </a>
    )
  );
}
