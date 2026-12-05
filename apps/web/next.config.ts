import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// The app and the worker share one .env at the repository root. Loaded here, before the build, so
// the public values below are inlined into the browser code. Values already set are kept.
const rootEnv = path.resolve(process.cwd(), existsSync(path.resolve(process.cwd(), "supabase")) ? "." : "../..", ".env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  cacheComponents: true,
  env: {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
  },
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
      to("/wallet", "/profile"),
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
