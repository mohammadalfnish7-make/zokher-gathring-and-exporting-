import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Only nudge coding agents about security upgrades of Next.js
    agentUpgrade: "security",
  },
  serverExternalPackages: ["pdf-parse", "@prisma/client", "prisma"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
