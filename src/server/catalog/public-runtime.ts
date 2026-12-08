import { cache } from "react";
import { and, eq, sql } from "drizzle-orm";
import { createPublicCatalog, fileCatalog, publishedComponentPlugins } from "../../data/public-catalog";
import { categoryRegistry } from "../../data/plugins";
import { indexAuthors } from "../../lib/authors";
import { catalogDatabase } from "./db";
import { catalogRelease, catalogReleaseState } from "./schema";
import { runtimeCatalogEnabled } from "./config";
import { materializePublicRelease } from "./public-release";
import { generatedIconManifest, generatedAvatars, githubRepositoryOwner, type IconManifest } from "../../data/plugin-icons";
import type { CategoryDefinition } from "../../data/category-ids";
import type { Editorial } from "../../../scripts/data/schema";

const file = { ...fileCatalog, publicAssetPaths: new Set<string>(), registry: categoryRegistry as readonly CategoryDefinition[],
  authors: indexAuthors(fileCatalog.publicPlugins), presentation: { registry: categoryRegistry, icons: generatedIconManifest, avatars: generatedAvatars } as { registry: readonly CategoryDefinition[]; icons: IconManifest; avatars?: Record<string, string> },
  releaseRevision: null as string | null, releaseId: null as string | null, fingerprint: null as string | null, sourceCommit: null as string | null,
  generatedAt: null as string | null, componentIds: publishedComponentPlugins.map(plugin => plugin.id),
  publishedMappings: new Map<string, Editorial["mapping"]>() };

async function readVersion(id: string, fingerprint: string, revision: string): Promise<typeof file> {
  const [release] = await catalogDatabase().select().from(catalogRelease)
    .where(and(eq(catalogRelease.id, id), eq(catalogRelease.status, "succeeded"), eq(catalogRelease.dataFingerprint, fingerprint), sql`${catalogRelease.updatedAt}::text = ${revision}`));
  if (!release) throw new Error("PUBLIC_CATALOG_UNAVAILABLE");
  const { plugins, groups, registry, icons, published } = materializePublicRelease(release.inputPackage, release.dataFingerprint);
  const catalog = createPublicCatalog(plugins, groups, registry);
  const publishedMappings = new Map(published.map(entry => [entry.id, entry.mapping]));
  const owners = new Set(plugins.map(plugin => githubRepositoryOwner(plugin.repositoryUrl)?.toLowerCase()));
  const logos = Object.entries(icons.authorLogos).filter(([id]) => publishedMappings.has(id));
  const authorLogos = Object.fromEntries(logos.map(([id, logo]) =>
    [id, { ...logo, path: "/api/catalog/logo/" + encodeURIComponent(logo.path.split("/").at(-1)!) }]));
  const avatarData = { ...release.inputPackage.observation.snapshot.authorAvatars, ...release.inputPackage.authorAvatars };
  const publishedAvatars = Object.entries(avatarData).filter(([owner]) => owners.has(owner));
  const avatars = Object.fromEntries(publishedAvatars.map(([owner, avatar]) =>
    [owner, "/api/catalog/avatar/" + encodeURIComponent(avatar.path.split("/").at(-1)!)]));
  const publicAssetPaths = new Set([...logos.map(([, logo]) => logo.path), ...publishedAvatars.map(([, avatar]) => avatar.path)]);
  return { ...catalog, registry, authors: indexAuthors(catalog.publicPlugins),
    presentation: { registry, icons: { ...icons, authorLogos }, avatars }, releaseRevision: revision, releaseId: id, fingerprint: release.dataFingerprint,
    sourceCommit: release.sourceCommit, generatedAt: release.inputPackage.generatedAt, componentIds: plugins.map(plugin => plugin.id),
    publishedMappings, publicAssetPaths };
}

const versions = new Map<string, Promise<typeof file>>();
async function currentCatalog(allowUninitialized = false) {
  if (!runtimeCatalogEnabled()) return file;
  // A purge rewrites historical payloads in place. A version ID alone must
  // never reuse a projection cached before the purge. The row revision also
  // covers erasure of unpublished entries, which may leave the public fingerprint unchanged.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [active] = await catalogDatabase().select({ id: catalogRelease.id, fingerprint: catalogRelease.dataFingerprint, revision: sql<string>`${catalogRelease.updatedAt}::text` })
      .from(catalogReleaseState).innerJoin(catalogRelease, eq(catalogRelease.id, catalogReleaseState.activeReleaseId))
      .where(eq(catalogRelease.status, "succeeded"));
    if (!active) {
      if (allowUninitialized) {
        const [state] = await catalogDatabase().select({ id: catalogReleaseState.activeReleaseId }).from(catalogReleaseState).limit(1);
        if (!state?.id) return file;
      }
      break;
    }
    const key = JSON.stringify([active.id, active.fingerprint, active.revision]);
    let result = versions.get(key);
    if (!result) {
      result = readVersion(active.id, active.fingerprint, active.revision).catch(error => {
        versions.delete(key);
        throw error;
      });
      versions.set(key, result);
      if (versions.size > 3) versions.delete(versions.keys().next().value!);
    }
    try { return await result; }
    catch (error) { if (attempt) throw error; }
  }
  throw new Error("PUBLIC_CATALOG_UNAVAILABLE");
}
export const readPublicCatalog = cache(() => currentCatalog());
// Staff queues can display stored plugin IDs when public metadata is unavailable.
export const readOptionalPublicCatalog = () => readPublicCatalog().catch(() => null);
// A database-mode workbench may already contain drafts before its first release.
export const readWorkbenchCatalog = () => currentCatalog(true);
