import categoryData from "@/data/generated/categories.json";
import "server-only";
import { after } from "next/server";
import { Pool } from "pg";
import groups from "../../../content/plugins/groups.json";
import { readLiveRepositoryCounts } from "../../../scripts/data/live-repository-counts";
import { repositoryObservation, repoId } from "../../../scripts/data/schema";
import type { GitHubMetrics, Plugin } from "../../data/catalog-types";
import release from "../../data/generated/release.json";
import repositoryCounts from "../../data/generated/repository-counts.json";
import { pluginIconFor } from "../../data/plugin-icons";
import { canonicalPluginId, publishedComponentPlugins } from "../../data/public-catalog";
import { dataVersion } from "../preview-version";
import { catalogPool } from "./db";
import { catalogDatabaseUrl } from "./config";

const publishedFingerprint = dataVersion(publishedComponentPlugins, groups, publishedComponentPlugins.map(pluginIconFor), categoryData);
const publishedIds = publishedComponentPlugins.map(({ id }) => id);
const ttl = 30_000;
const retryDelay = 5_000;
const readDeadline = 1_500;

type Metrics = ReadonlyMap<string, GitHubMetrics>;
type MetricsCache = {
  key: string;
  pool: Pool;
  metrics: Metrics;
  refreshAfter: number;
  pending?: Promise<Metrics>;
};
const runtime = globalThis as typeof globalThis & { dshPublicMetrics?: MetricsCache };

type CatalogMetricsScope = { releaseId: string | null; fingerprint: string | null; componentIds: string[]; canonicalPluginId: (id: string) => string };

async function readMetrics(pool: Pool, releaseId: string, now: number, scope: CatalogMetricsScope, observationId?: string) {
  const result = await pool.query<{ id: unknown; pluginIds: string[]; sample: unknown }>(`
    with approved_repositories as (
      select entry #> '{mapping,repoId}' as id, array_agg(entry ->> 'id') as "pluginIds"
      from catalog_release
      cross join lateral jsonb_array_elements(input_package -> 'editorial') as item(entry)
      where catalog_release.id = $1 and data_fingerprint = $2
        and input_package ->> 'dataFingerprint' = $2
        and entry ->> 'publicationStatus' = 'published'
        and entry ->> 'id' = any($3::text[])
      group by 1
    ), latest as (
      select snapshot from catalog_observations where ($4::uuid is null or id = $4) order by captured_at desc, id desc limit 1
    ), observed as materialized (
      select snapshot -> 'repositories' as repos from latest where snapshot -> 'schemaVersion' = '1'::jsonb
    )
    select approved.*, item.value -> 'repository' as sample
    from observed cross join lateral jsonb_each(observed.repos) as item
    join approved_repositories approved on item.key = (approved.id #>> '{}')
    where jsonb_typeof(approved.id) = 'number'
  `, [releaseId, scope.fingerprint, scope.componentIds, observationId ?? null]);

  const issueCounts = await readLiveRepositoryCounts().catch(() => {
    console.warn("Public issue counts temporarily unavailable");
    return {} as Awaited<ReturnType<typeof readLiveRepositoryCounts>>;
  });
  const metrics = new Map<string, GitHubMetrics>();
  for (const { id, pluginIds, sample } of result.rows) {
    const repositoryId = repoId.safeParse(id);
    const observation = repositoryObservation.safeParse(sample);
    if (!repositoryId.success || !observation.success) continue;
    const { value, lastSuccessAt, fetchedAt, status } = observation.data;
    const succeededAt = Date.parse(lastSuccessAt ?? "");
    const sampledAt = Date.parse(fetchedAt);
    if (!value || value.repoId !== repositoryId.data || !lastSuccessAt ||
        !Number.isFinite(succeededAt) || !Number.isFinite(sampledAt) ||
        succeededAt > sampledAt || succeededAt > now ||
        (status !== "error" && succeededAt !== sampledAt) ||
        (value.repositoryPushedAt !== null && !Number.isFinite(Date.parse(value.repositoryPushedAt)))) continue;
    const counts = issueCounts[repositoryId.data];
    const metric: GitHubMetrics = { stars: value.stars, pushedAt: value.repositoryPushedAt, archived: value.archived, lastSuccessAt,
      ...(value.forks !== undefined ? { forks: value.forks } : {}),
      ...(value.openIssuesAndPullRequests !== undefined ? { openIssuesAndPullRequests: value.openIssuesAndPullRequests } : {}) };
    if (counts && Date.parse(counts.checkedAt) <= now) {
      metric.countsCheckedAt = counts.checkedAt;
      metric.openIssues = counts.openIssues;
      if (metric.forks === undefined || Date.parse(counts.checkedAt) >= succeededAt) metric.forks = counts.forks;
    }
    for (const pluginId of pluginIds) {
      metrics.set(pluginId, metric);
      metrics.set(scope.canonicalPluginId(pluginId), metric);
    }
  }
  return metrics;
}

function createCache(key: string, connectionString: string): MetricsCache {
  const pool = new Pool({
    connectionString, max: 1, connectionTimeoutMillis: 1_000, statement_timeout: 900, query_timeout: 1_250,
  });
  pool.on("error", () => console.warn("Public repository metrics connection dropped"));
  return { key, pool, metrics: new Map(), refreshAfter: 0 };
}

async function refresh(cache: MetricsCache, releaseId: string, now: number, scope: CatalogMetricsScope) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("METRICS_READ_TIMEOUT")), readDeadline);
    });
    const next = await Promise.race([readMetrics(cache.pool, releaseId, now, scope), timeout]);
    const metrics = new Map(cache.metrics);
    for (const [id, metric] of next) {
      const previous = metrics.get(id);
      if (!previous || Date.parse(metric.lastSuccessAt) >= Date.parse(previous.lastSuccessAt)) {
        if (previous?.countsCheckedAt && (!metric.countsCheckedAt || metric.countsCheckedAt < previous.countsCheckedAt)) {
          metrics.set(id, { ...metric, countsCheckedAt: previous.countsCheckedAt, openIssues: previous.openIssues });
        } else {
          metrics.set(id, metric);
        }
      }
    }
    cache.metrics = metrics;
    cache.refreshAfter = now + ttl;
  } catch {
    cache.refreshAfter = Date.now() + retryDelay;
    console.warn("Public repository metrics temporarily unavailable");
  } finally {
    clearTimeout(timer);
    cache.pending = undefined;
  }
  return cache.metrics;
}

export function publicRepositoryMetrics(catalog?: CatalogMetricsScope) {
  if (process.env.PUBLIC_REPOSITORY_METRICS_ENABLED !== "1") return;
  const releaseId = catalog?.releaseId ?? release.releaseId ?? (process.env.CATALOG_EDIT_MODE?.trim().toLowerCase() === "db"
    ? process.env.PUBLIC_REPOSITORY_METRICS_RELEASE_ID?.trim() : undefined);
  const url = catalogDatabaseUrl();
  if (!releaseId || !url || (!catalog?.releaseId && release.releaseId && release.dataFingerprint !== publishedFingerprint)) return;
  const scope = catalog?.releaseId ? catalog : { releaseId, fingerprint: publishedFingerprint, componentIds: publishedIds, canonicalPluginId };
  const key = releaseId + ":" + scope.fingerprint;
  if (runtime.dshPublicMetrics?.key !== key) {
    void runtime.dshPublicMetrics?.pool.end().catch(() => undefined);
    runtime.dshPublicMetrics = createCache(key, url);
  }
  const cache = runtime.dshPublicMetrics;
  const now = Date.now();
  const { metrics } = cache;
  if (now < cache.refreshAfter) return metrics;
  const hasMetrics = metrics.size > 0;
  if (!cache.pending) {
    cache.pending = refresh(cache, releaseId, now, scope);
    if (hasMetrics) after(cache.pending);
  }
  return hasMetrics ? metrics : cache.pending;
}

// Staff pagination pins the observations used for ordering. The public directory
// continues to refresh asynchronously, while a changed staff cursor needs the new order immediately.
let workbench: { key: string; reading: Promise<Metrics> } | undefined;
export async function workbenchRepositoryMetrics(catalog: CatalogMetricsScope & { releaseRevision: string | null }) {
  if (process.env.PUBLIC_REPOSITORY_METRICS_ENABLED !== "1" || !catalog.releaseId) {
    return { metrics: await publicRepositoryMetrics(catalog), observation: undefined };
  }
  const pool = await catalogPool();
  const { rows } = await pool.query<{ id: string }>("select id from catalog_observations order by captured_at desc, id desc limit 1");
  const observation = rows[0]?.id ?? null;
  if (!observation) return { metrics: undefined, observation };
  const key = JSON.stringify([catalog.releaseId, catalog.releaseRevision, observation]);
  if (workbench?.key !== key) {
    const reading = readMetrics(pool, catalog.releaseId, Date.now(), catalog, observation).catch(error => {
      if (workbench?.key === key) workbench = undefined;
      throw error;
    });
    workbench = { key, reading };
  }
  return { metrics: await workbench.reading, observation };
}

export function withRepositoryMetrics(plugin: Plugin, metrics: Metrics | undefined): Plugin {
  const current = metrics?.get(plugin.id);
  const baseline = plugin.metrics.github;
  let selected = current;
  if (current && baseline) {
    const age = Date.parse(current.lastSuccessAt) - Date.parse(baseline.lastSuccessAt);
    if (age < 0 || (age === 0 && (current.stars !== baseline.stars || current.pushedAt !== baseline.pushedAt))) selected = undefined;
  }
  const github = selected ?? baseline;
  if (!github) return plugin;
  const slug = plugin.repositoryUrl.replace(/^https:\/\/github\.com\//i, "").toLowerCase();
  const counts = (repositoryCounts.repositories as Record<string, { forks: number; openIssues: number; checkedAt: string }>)[slug];
  const enriched = counts && (!github.countsCheckedAt || counts.checkedAt > github.countsCheckedAt) ? { ...github, openIssues: counts.openIssues, countsCheckedAt: counts.checkedAt,
    forks: Date.parse(counts.checkedAt) >= Date.parse(github.lastSuccessAt) ? counts.forks : github.forks ?? counts.forks } : github;
  return { ...plugin, metrics: { ...plugin.metrics, github: enriched } };
}
