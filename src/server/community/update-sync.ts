import { compileCatalog } from "../../../scripts/data/catalog";
import { activeBaseline, baselineEditorial } from "../catalog/store";
import { catalogObservation } from "../catalog/schema";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { readPublicCatalog } from "../catalog/public-runtime";
import { communityPool, database } from "./db";
import { archiveCatalogVersions, archivePublicVersions, deliverUpdates } from "./plugin-updates";
import { pluginUpdates, updateSyncState } from "./schema";

const releaseSchema = z.object({
  id: z.number().int().positive(), tag_name: z.string().min(1), name: z.string().nullable(),
  body: z.string().nullable(), draft: z.boolean(), prerelease: z.boolean(),
  published_at: z.string().nullable(), html_url: z.string(),
});
export function githubRepository(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(parsed.pathname);
    return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
  } catch { return null; }
}

export function releaseUpdates(data: unknown, repository: string, pluginIds: string[], now = Date.now()) {
  return z.array(releaseSchema).max(100).parse(data).flatMap(release => {
    if (release.draft || release.prerelease || !release.published_at) return [];
    const publishedAt = new Date(release.published_at);
    if (!Number.isFinite(publishedAt.getTime()) || publishedAt.getTime() > now) return [];
    // Do not follow upstream-supplied URLs or render release Markdown as HTML.
    const sourceUrl = `https://github.com/${repository}/releases/tag/${encodeURIComponent(release.tag_name)}`;
    return pluginIds.map(pluginId => ({
      id: `github:${pluginId}:${release.id}`, pluginId, kind: "github_release" as const,
      title: `GitHub Release · ${release.name || release.tag_name}`.slice(0, 200),
      body: (release.body?.trim() || `正式版本 ${release.tag_name}`).slice(0, 8000), sourceUrl, publishedAt,
    }));
  });
}

async function boundedJson(response: Response) {
  if (!response.body) throw new Error("EMPTY_RESPONSE");
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) { await reader.cancel(); throw new Error("RESPONSE_TOO_LARGE"); }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } finally { reader.releaseLock(); }
}

type SyncTransaction = Parameters<Parameters<ReturnType<typeof database>["transaction"]>[0]>[0];

async function persistCooldown(tx: SyncTransaction, repository: string, nextPage: number, nextAttemptAt: Date) {
  await tx.insert(updateSyncState).values({ repository: "_github_cooldown", nextAttemptAt, error: "GITHUB_RATE_LIMIT" })
    .onConflictDoUpdate({ target: updateSyncState.repository, set: { nextAttemptAt, error: "GITHUB_RATE_LIMIT" } });
  await tx.update(updateSyncState).set({ nextPage, nextAttemptAt, error: "GITHUB_RATE_LIMIT" })
    .where(eq(updateSyncState.repository, repository));
}

async function withRepositoryLock(repository: string, action: () => Promise<void>) {
  const client = await communityPool().connect();
  const lockKey = "plugin-releases:" + repository;
  let locked = false;
  let destroyClient = false;
  const onError = () => { destroyClient = true; };
  client.on("error", onError);
  try {
    const lock = await client.query<{ locked: boolean }>("select pg_try_advisory_lock(hashtextextended($1, 0)) as locked", [lockKey]);
    locked = Boolean(lock.rows[0]?.locked);
    if (!locked) return;
    await action();
  } finally {
    client.off("error", onError);
    if (locked) {
      await client.query("select pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]).catch(() => {
        destroyClient = true;
      });
    }
    client.release(destroyClient);
  }
}

/** Each repository locks per-repo without holding a DB transaction open over GitHub I/O. */
export async function syncPluginUpdates(options: {
  fetch?: typeof fetch; token?: string; requestBudget?: number; pagesPerRepository?: number;
  repositories?: string[]; force?: boolean; releaseId?: string;
} = {}) {
  const current = await readPublicCatalog();
  const { publicCommunityPluginIds, publicPlugin } = current;
  const db = database();
  const npmArchived = await db.transaction(async tx => {
    let count = await archivePublicVersions(tx, current);
    if (options.releaseId) {
      const baseline = await activeBaseline(tx);
      if (baseline?.release.id !== options.releaseId) throw new Error("ACTIVE_CATALOG_RELEASE_MISMATCH");
      const [observation] = await tx.select().from(catalogObservation)
        .orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1);
      if (observation) {
        // Revalidate observed mappings against the frozen editorial package,
        // then intersect with the public worker's own package identities.
        const { pkg } = baseline;
        const catalog = compileCatalog(baselineEditorial(pkg), pkg.reviews, observation.snapshot);
        count += await archiveCatalogVersions(catalog.plugins.filter(plugin => {
          const frozen = publicPlugin(plugin.id)?.metrics.npm;
          return frozen?.state === "confirmed" && frozen.name === plugin.metrics.npm.name;
        }), tx);
      }
    }
    await deliverUpdates(tx, undefined, current);
    return count;
  });
  const targets = new Map<string, string[]>();
  for (const id of publicCommunityPluginIds) {
    const repository = githubRepository(publicPlugin(id)!.repositoryUrl);
    if (!repository || (options.repositories && !options.repositories.includes(repository))) continue;
    targets.set(repository, [...(targets.get(repository) ?? []), id]);
  }
  const states = new Map((await db.select().from(updateSyncState)).map(row => [row.repository, row]));
  const result = { repositories: 0, requests: 0, inserted: 0, npmArchived, failed: 0, deferred: false };
  if ((states.get("_github_cooldown")?.nextAttemptAt.getTime() ?? 0) > Date.now()) return { ...result, deferred: true };
  const budget = Math.max(2, Math.min(500, options.requestBudget ?? 100));
  const pages = Math.max(1, Math.min(10, options.pagesPerRepository ?? 2));
  const sorted = [...targets].sort(([a], [b]) => (states.get(a)?.nextAttemptAt.getTime() ?? 0) - (states.get(b)?.nextAttemptAt.getTime() ?? 0));
  for (const [repository, ids] of sorted) {
    if (result.requests + 2 > budget || result.deferred) break;
    if (!options.force && (states.get(repository)?.nextAttemptAt.getTime() ?? 0) > Date.now()) continue;
    try {
      await withRepositoryLock(repository, async () => {
        await db.insert(updateSyncState).values({ repository }).onConflictDoNothing();
        const [state] = await db.select().from(updateSyncState).where(eq(updateSyncState.repository, repository));
        if (!options.force && state.nextAttemptAt.getTime() > Date.now()) return;

        let page = state.nextPage;
        let complete = false;
        let rateLimitUntil: Date | null = null;
        const collected: (typeof pluginUpdates.$inferInsert)[] = [];

        const request = async (suffix: string) => {
          result.requests++;
          const response = await (options.fetch ?? fetch)(`https://api.github.com/repos/${repository}${suffix}`, {
            headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10",
              ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
            signal: AbortSignal.timeout(15_000), redirect: "error", cache: "no-store",
          });
          if (response.status === 403 || response.status === 429) {
            const retry = Number(response.headers.get("retry-after"));
            const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
            rateLimitUntil = new Date(Math.min(Date.now() + 86_400_000, Math.max(Date.now() + 60_000, reset || Date.now() + (retry || 3600) * 1000)));
            return null;
          }
          if (!response.ok) throw new Error(`GITHUB_HTTP_${response.status}`);
          return response;
        };

        // A token may access private repositories. Never expose releases from a repository
        // that has become private since it was added to the public directory.
        const metadata = await request("");
        if (!metadata) {
          await db.transaction(tx => persistCooldown(tx, repository, page, rateLimitUntil!));
          result.deferred = true;
          return;
        }
        const visibility = z.object({ private: z.boolean() }).parse(await boundedJson(metadata));
        if (visibility.private) throw new Error("GITHUB_REPOSITORY_NOT_PUBLIC");

        for (let count = 0; count < pages && result.requests < budget; count++) {
          const response = await request(`/releases?per_page=100&page=${page}`);
          if (!response) break;
          const payload = await boundedJson(response);
          collected.push(...releaseUpdates(payload, repository, ids));
          page++;
          if (Array.isArray(payload) && payload.length < 100) { complete = true; break; }
        }

        let added = 0;
        await db.transaction(async tx => {
          if (collected.length) {
            added = (await tx.insert(pluginUpdates).values(collected).onConflictDoNothing().returning({ id: pluginUpdates.id })).length;
          }
          await deliverUpdates(tx, undefined, current);
          if (rateLimitUntil) {
            await persistCooldown(tx, repository, page, rateLimitUntil);
            result.deferred = true;
          } else {
            await tx.update(updateSyncState).set({ nextPage: complete ? 1 : page,
              nextAttemptAt: new Date(Date.now() + (complete ? 3600_000 : 60_000)), lastSuccessAt: new Date(), error: null,
            }).where(eq(updateSyncState.repository, repository));
          }
        });
        result.inserted += added;
        result.repositories++;
      });
    } catch (error) {
      result.failed++;
      const code = error instanceof Error && /^GITHUB_(HTTP_\d+|REPOSITORY_NOT_PUBLIC)$/.test(error.message) ? error.message : "UPDATE_SYNC_FAILED";
      await db.insert(updateSyncState).values({ repository, error: code, nextAttemptAt: new Date(Date.now() + 3600_000) })
        .onConflictDoUpdate({ target: updateSyncState.repository, set: { error: code, nextAttemptAt: new Date(Date.now() + 3600_000) } });
      // Existing events and the last successful pagination checkpoint are retained.
    }
  }
  return result;
}
