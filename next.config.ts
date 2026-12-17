import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const config: NextConfig = {
  reactStrictMode: true,
  // Don't let `next dev` write agent instruction files into the repo.
  agentRules: false,
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
  outputFileTracingExcludes: { "*": ["concept/**", "tests/**", "scripts/**"] },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;
