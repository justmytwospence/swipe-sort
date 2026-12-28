import type { MetadataRoute } from "next";

/** Staging is public but never indexed; production lets crawlers see the public pages only. */
export default function robots(): MetadataRoute.Robots {
  if (process.env.VERCEL_ENV === "preview") return { rules: [{ userAgent: "*", disallow: "/" }] };
  return { rules: [{ userAgent: "*", allow: ["/", "/share/", "/t/", "/methodology", "/privacy", "/copyright"], disallow: ["/api/", "/s/", "/library", "/account", "/new"] }] };
}
