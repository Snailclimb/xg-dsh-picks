import type { NextConfig } from "next";

const assetPrefix = process.env.NODE_ENV === "production" ? process.env.NEXT_ASSET_PREFIX || undefined : undefined;

const nextConfig: NextConfig = {
  assetPrefix,
  crossOrigin: assetPrefix ? "anonymous" : undefined,
  devIndicators: false,
  poweredByHeader: false,
  logging: { incomingRequests: { ignore: [/\/api\/(?:auth|wechat|account\/link)(?:\/|\?|$)/] } },
  async headers() {
    return ["/admin/:path*", "/account/:path*", "/auth/:path*", "/support/:path*", "/submit", "/api/:path*"]
      .map(source => ({ source, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }));
  },
  // The Gitee host completes next typegen and tsc in a separate process before bundling.
  typescript: { ignoreBuildErrors: process.env.DSH_TYPES_VERIFIED === "1" },
  ...(process.env.DSH_TYPES_VERIFIED === "1" ? { experimental: { cpus: 1 } } : {}),
  async rewrites() {
    const requestRendering = { type: "header" as const, key: "x-catalog-request-render", value: "1" };
    return { beforeFiles: [
      { source: "/", destination: "/catalog-render", has: [requestRendering] },
      { source: "/plugins/:id", destination: "/catalog-render/plugins/:id", has: [requestRendering] },
    ] };
  },
};

export default nextConfig;
