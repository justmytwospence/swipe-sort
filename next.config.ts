import type { NextConfig } from "next";
import { openSources } from "./src/domain/gates";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

// Staging (Vercel Preview) is publicly reachable so the staging app and Apple can load it; keep it out of search.
const staging = process.env.VERCEL_ENV === "preview";

const config: NextConfig = {
  reactStrictMode: true,
  // Don't let `next dev` write agent instruction files into the repo.
  agentRules: false,
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
  // Inlined into the server and the browser alike: which gated sources exist at all.
  env: { SWIPESORT_SOURCES: openSources(process.env).join() },
  outputFileTracingExcludes: { "*": ["concept/**", "tests/**", "scripts/**"] },
  async headers() {
    return [
      { source: "/:path*", headers: staging ? [...securityHeaders, { key: "X-Robots-Tag", value: "noindex, nofollow" }] : securityHeaders },
      // The worker and its offline page are always revalidated, so a deploy reaches installed apps on next launch.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, max-age=0" }, { key: "Service-Worker-Allowed", value: "/" }] },
      { source: "/offline.html", headers: [{ key: "Cache-Control", value: "no-cache, max-age=0" }] },
    ];
  },
};

export default config;
