import { and, desc, inArray, sql } from "drizzle-orm";
import { readPublicCatalog } from "../catalog/public-runtime";
import { database } from "./db";
import type { Plugin } from "../../data/catalog-types";
import { pluginUpdates } from "./schema";

type Writer = Pick<ReturnType<typeof database>, "insert">;
type Catalog = Awaited<ReturnType<typeof readPublicCatalog>>;

export async function archivePublicVersions(writer: Writer = database(), catalog?: Catalog) {
  const { publicCommunityPluginIds, publicPlugin } = catalog ?? await readPublicCatalog();
  return archiveCatalogVersions(publicCommunityPluginIds.map(id => publicPlugin(id)!), writer);
}

export async function archiveCatalogVersions(plugins: readonly Plugin[], writer: Writer = database()) {
  const rows = plugins.flatMap(plugin => {
    const id = plugin.id;
    const npm = plugin.metrics.npm;
    const version = npm.state === "confirmed" ? npm.version : null;
    if (!version?.publishedAt || !npm.name || !Number.isFinite(Date.parse(version.publishedAt)) || Date.parse(version.publishedAt) > Date.now()) return [];
    return [{ id: `version:${id}:${version.version}`, pluginId: id, kind: "version" as const,
      title: `新版本 ${version.version}`.slice(0, 200), body: `npm ${npm.name} 发布了 ${version.version}。`,
      sourceUrl: `https://www.npmjs.com/package/${encodeURIComponent(npm.name)}/v/${encodeURIComponent(version.version)}`,
      publishedAt: new Date(version.publishedAt) }];
  });
  if (!rows.length) return 0;
  return (await writer.insert(pluginUpdates).values(rows).onConflictDoNothing().returning({ id: pluginUpdates.id })).length;
}

export async function updateHistory(pluginId: string | undefined, cursor?: { at: string; id: string }, catalog?: Catalog) {
  const { publicCommunityPluginIds, canonicalPluginId } = catalog ?? await readPublicCatalog();
  const ids = pluginId ? publicCommunityPluginIds.filter(id => canonicalPluginId(id) === canonicalPluginId(pluginId)) : publicCommunityPluginIds;
  const rows = await database().select().from(pluginUpdates).where(and(inArray(pluginUpdates.pluginId, ids),
    cursor ? sql`(${pluginUpdates.publishedAt}, ${pluginUpdates.id}) < (${cursor.at}::timestamptz, ${cursor.id}::text)` : undefined))
    .orderBy(desc(pluginUpdates.publishedAt), desc(pluginUpdates.id)).limit(26);
  const last = rows[24];
  return { rows: rows.slice(0, 25), nextCursor: rows.length > 25 ? Buffer.from(JSON.stringify({ at: last.publishedAt.toISOString(), id: last.id })).toString("base64url") : null };
}
