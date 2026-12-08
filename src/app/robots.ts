import type { MetadataRoute } from "next";
import { indexableOrigin } from "@/lib/public-site";

export default function robots(): MetadataRoute.Robots {
  const origin = indexableOrigin();
  if (!origin) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/api/", "/account", "/auth/", "/catalog-render", "/support"] },
    sitemap: origin + "/sitemap.xml",
  };
}
