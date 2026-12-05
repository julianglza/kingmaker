import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Shared workspace code is TypeScript source; the Postgres drivers stay as plain Node modules.
  transpilePackages: ["@app/core"],
  serverExternalPackages: ["pg", "@electric-sql/pglite"],
  // Old addresses from before the pages were merged still land somewhere sensible.
  async redirects() {
    const to = (source: string, destination: string) => ({ source, destination, permanent: false });
    return [
      to("/prices", "/markets"),
      to("/trends", "/markets"),
      to("/sectors", "/markets?tab=sectors"),
      to("/derivatives", "/markets?tab=derivatives"),
      to("/screener", "/markets?tab=onchain"),
      to("/stablecoins", "/markets?tab=stablecoins"),
      to("/rwa", "/markets?tab=rwa"),
      to("/treasuries", "/markets?tab=treasuries"),
      to("/brief", "/research"),
      to("/analytics", "/sources"),
      to("/alerts", "/settings"),
      to("/wallet", "/settings"),
    ];
  },
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
