import type { MetadataRoute } from "next";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { connection } from "next/server";
import { authorHref } from "@/lib/authors";
import { indexableOrigin } from "@/lib/public-site";

export const dynamic = "force-dynamic";

function parseLastModified(value?: string | null): Date | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time);
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = indexableOrigin();
  if (!origin) return [];
  if (runtimeCatalogEnabled()) await connection();
  const { publicPlugins, authors } = await readPublicCatalog();
  const staticEntries: MetadataRoute.Sitemap = ["/", "/trending", "/guide", "/faq"].map(path => ({
    url: origin + path,
  }));
  const pluginEntries: MetadataRoute.Sitemap = publicPlugins.map(plugin => {
    const lastModified = parseLastModified(plugin.sourceCheckedAt ?? plugin.addedAt);
    return {
      url: origin + "/plugins/" + encodeURIComponent(plugin.id),
      ...(lastModified ? { lastModified } : {}),
    };
  });
  const authorEntries: MetadataRoute.Sitemap = [...authors.values()].map(({ account }) => ({
    url: origin + authorHref(account),
  }));
  return [...staticEntries, ...pluginEntries, ...authorEntries];
}
