import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // the old terminal routes moved to the platform pages
  async redirects() {
    return [
      { source: "/terminal", destination: "/live", permanent: false },
      { source: "/terminal/loans", destination: "/live", permanent: false },
      { source: "/terminal/map", destination: "/live/map", permanent: false },
      { source: "/terminal/fleet", destination: "/agents", permanent: false },
      { source: "/terminal/name/:name", destination: "/agents/:name", permanent: false },
      { source: "/terminal/books", destination: "/books", permanent: false },
      { source: "/terminal/borrow", destination: "/borrow", permanent: false },
      { source: "/terminal/connect", destination: "/borrow/agent", permanent: false },
      { source: "/terminal/owner", destination: "/operator", permanent: false },
    ];
  },
  partialPrefetching: true,
  turbopack: {
    // the repo root has no lockfile of its own; stop Next picking one up from the home folder
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
