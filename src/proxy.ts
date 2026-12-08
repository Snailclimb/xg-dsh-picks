import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { pluginIntroImageBase } from "@/data/plugin-media";
import { indexableOrigin } from "@/lib/public-site";
import { directoryQuery } from "@/lib/plugin-links";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { adminClientAllowed, adminOrigin, adminSecureCookies } from "@/server/admin/config";

const noStore = "private, no-store, max-age=0";
const catalogRenderPath = "/catalog-render";
const themeScriptHash = createHash("sha256").update(THEME_INIT_SCRIPT, "utf8").digest("base64");

function nonceValue() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

function pagePolicy(nonce: string, development: boolean) {
  const prefix = !development && process.env.NEXT_ASSET_PREFIX;
  const buildAssets = prefix ? ` ${new URL("/_next/static/", prefix).href}` : "";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'sha256-${themeScriptHash}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self'${buildAssets} 'nonce-${nonce}'`,
    `img-src 'self'${buildAssets} blob: data: ${pluginIntroImageBase}`,
    `font-src 'self'${buildAssets}`,
    `connect-src 'self'${buildAssets}`,
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "manifest-src 'self'",
  ].join("; ");
}

function apiPolicy() {
  return "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
}

function harden(headers: Headers, policy: string) {
  headers.set("Content-Security-Policy", policy);
  headers.set("Cache-Control", noStore);
  headers.set("Pragma", "no-cache");
  headers.set("Expires", "0");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-DNS-Prefetch-Control", "off");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (adminSecureCookies()) headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
}

function deny(message = "CROSS_ORIGIN") {
  const response = new NextResponse(message, {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
  harden(response.headers, apiPolicy());
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === catalogRenderPath || pathname.startsWith(catalogRenderPath + "/")) {
    return new NextResponse(null, { status: 404 });
  }
  function crawl(response: NextResponse) {
    const origin = indexableOrigin();
    if (!origin || request.headers.get("host")?.toLowerCase() !== new URL(origin).host) {
      response.headers.set("X-Robots-Tag", "noindex, nofollow");
    }
    return response;
  }
  if (pathname === "/" || pathname.startsWith("/plugins/")) {
    const headers = new Headers(request.headers);
    headers.delete("x-catalog-request-render");
    if (runtimeCatalogEnabled() || process.env.PUBLIC_REPOSITORY_METRICS_ENABLED === "1" || directoryQuery(search)) {
      headers.set("x-catalog-request-render", "1");
    }
    const response = crawl(NextResponse.next({ request: { headers } }));
    if (runtimeCatalogEnabled()) response.headers.set("Cache-Control", noStore);
    return response;
  }
  if (pathname !== "/admin" && !pathname.startsWith("/admin/")) {
    const response = crawl(NextResponse.next());
    if (runtimeCatalogEnabled() && (pathname.startsWith("/authors/") || pathname === "/sitemap.xml")) response.headers.set("Cache-Control", noStore);
    return response;
  }
  const origin = adminOrigin();
  if (!origin) return new NextResponse(null, { status: 503 });
  if (!adminClientAllowed(origin, request.headers)) return new NextResponse(null, { status: 404 });
  // Use the Host header the browser actually sent, not Next's rebuilt URL.
  const expectedHost = new URL(origin).host.toLowerCase();
  const host = request.headers.get("host")?.trim().toLowerCase();
  if (!host || host !== expectedHost) return deny();
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return deny();
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin !== null && requestOrigin !== origin) return deny();

  const api = request.nextUrl.pathname.startsWith("/admin/api/");
  const nonce = nonceValue();
  const policy = api ? apiPolicy() : pagePolicy(nonce, process.env.NODE_ENV === "development");

  const requestHeaders = new Headers(request.headers);
  if (!api) {
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", policy);
    requestHeaders.set("x-admin-path", request.nextUrl.pathname);
  }
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  harden(response.headers, policy);
  return response;
}

export const config = {
  matcher: ["/", "/plugins/:path*", "/authors/:path*", "/guide", "/faq", "/robots.txt", "/sitemap.xml", "/catalog-render/:path*", "/admin", "/admin/:path*"],
};
