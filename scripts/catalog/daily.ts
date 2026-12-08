import { admitList } from "./admit";
import type { ListedSource } from "./admission-source";
import { authorizeCli } from "../../src/server/catalog/releases";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { checkQueue, discover, type Queue } from "../data/candidates";
import { checkObservations } from "../data/catalog";
import { candidate as candidateSchema, configSchema, editorialRecord, review as reviewSchema, type Candidate, type Identity, type Observations, type Review } from "../data/schema";
import { createDailyHttp, readCollectionState, writeCollectionState } from "./collection-runtime";
import { Report } from "../data/report";
import { saveReport, projectRoot, readJson } from "../data/storage";
import { defaultCron, schedulerCron, schedulerEnabled } from "../../src/server/repository-sync/config";
import { releasedMetrics, scheduledDownloadIntervalMs } from "../data/collection-batches";
import { refreshPublishedDownloads, synchronize } from "../data/sync";
import { collectAuthorAvatars, collectCandidateAvatars } from "../data/avatar-collection";
import { candidateLockKey, catalogMode } from "../../src/server/catalog/config";
import { catalogDatabaseOnClient, catalogPool, closeCatalogDatabase } from "../../src/server/catalog/db";
import { acquireCatalogSessionLock, releaseCatalogSessionLock } from "../../src/server/catalog/lock";
import {
  catalogCandidate,
  catalogErasedIdentity,
  catalogDiscoveryState,
  catalogObservation,
  catalogReview,
  catalogPluginRevision,
} from "../../src/server/catalog/schema";
import { activeBaseline, candidateIdentities, findCandidateByAliases } from "../../src/server/catalog/store";
import { erasedCandidateDigests, erasedDigest } from "../../src/server/catalog/erased-identities";
import { candidateIdentityKey } from "../../src/server/catalog/validation";
import { canonicalJson } from "../../src/server/preview-version";
import { createHash } from "node:crypto";
import { refreshRepositoryCounts } from "../data/live-repository-counts";
import { collectCandidateMetrics } from "./candidate-metrics";

export function fixtureTransport(path: string) {
  let loaded: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }> = {};
  return {
    async load() {
      loaded = JSON.parse(await readFile(path, "utf8"));
    },
    fetch: async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const entry = loaded[url.href] ?? loaded[url.pathname] ?? null;
      if (!entry) return new Response(JSON.stringify({ message: "fixture missing" }), { status: 404 });
      const body = entry.body === undefined ? "" : typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body);
      return new Response(body, { status: entry.status ?? 200, headers: entry.headers });
    },
  };
}

type StoredCandidate = typeof catalogCandidate.$inferSelect;

function toReview(row: StoredCandidate, latest: typeof catalogReview.$inferSelect | null, identity: Identity): Review | null {
  if (!latest) return null;
  const mapping = latest.sourceMapping as { npm?: { name?: string | null } } | null;
  const parsed = reviewSchema.safeParse({
    candidateId: row.candidateId,
    identity,
    status: latest.status,
    reason: latest.reason,
    reviewedAt: new Date().toISOString().slice(0, 10),
    pluginId: latest.status === "approved" ? latest.targetPluginId : null,
    npmPackage: mapping?.npm?.name ?? null,
  });
  return parsed.success ? parsed.data : null;
}

type DailyOptions = { discoverCandidates?: boolean; countsFile?: string; pluginId?: string; due?: boolean; fixtures?: string; now?: Date; candidateMetricsOnly?: boolean; candidateAvatarsOnly?: boolean; downloadsOnly?: boolean; publishAs?: string };

export async function runDaily(options: DailyOptions = {}, publishScreened = admitList): Promise<Record<string, unknown> & { admission?: Awaited<ReturnType<typeof admitList>> }> {
  if (!options.publishAs) return collectDaily(options);
  if (options.discoverCandidates === false || (options.fixtures && publishScreened === admitList) || options.pluginId || options.candidateAvatarsOnly || options.candidateMetricsOnly || options.downloadsOnly)
    throw new Error("正式收录仅适用于真实的插件发现任务");
  await authorizeCli(options.publishAs);
  const screened = new Map<string, ListedSource>();
  const collection = await collectDaily(options, screened);
  // Collection releases its session lock before individual publication transactions begin.
  const admission = await publishScreened([...screened.values()], options.publishAs);
  return { ...collection, admission };
}

async function collectDaily(options: DailyOptions, screened?: Map<string, ListedSource>) {
  if (options.pluginId !== undefined && !/^[a-z0-9][a-z0-9-]{0,119}$/.test(options.pluginId)) throw new Error("INVALID_PLUGIN_ID");
  const restricted = options.candidateMetricsOnly || options.candidateAvatarsOnly || options.downloadsOnly || !!options.pluginId;
  const discoverCandidates = !restricted && options.discoverCandidates !== false;
  if ([options.candidateMetricsOnly, options.candidateAvatarsOnly, options.downloadsOnly, options.pluginId].filter(Boolean).length > 1) throw new Error("CONFLICTING_COLLECTION_OPTIONS");
  if (catalogMode() !== "db") throw new Error("CATALOG_DB_REQUIRED");
  const pool = await catalogPool();
  const client = await pool.connect();
  const started = new Date(options.now ?? Date.now());
  const runId = "run-" + started.toISOString().replace(/[:.]/g, "-").toLowerCase() + "-" + randomUUID().slice(0, 8);
  const report = new Report();
  let summary: Record<string, unknown> = { runId, collection: "failed" };
  try {
    if (!(await acquireCatalogSessionLock(client))) throw new Error("RELEASE_BUSY");
    const db = catalogDatabaseOnClient(client);
    const baseline = await activeBaseline(db);
    if (!baseline) throw new Error("NO_BASELINE");
    const editorial = editorialRecord.array().parse(baseline.pkg.editorial);
    const target = editorial.filter(({ publicationStatus }) => publicationStatus === "published");

    const observationRows = await db.select().from(catalogObservation)
      .orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1);
    const current = observationRows[0] ?? null;
    const snapshot: Observations = current ? structuredClone(current.snapshot) : structuredClone(baseline.pkg.observation.snapshot);
    const stateRows = await db.select().from(catalogDiscoveryState).limit(1);
    const collectionState = readCollectionState(stateRows[0]?.cursor);

    const maintainCandidates = options.discoverCandidates !== false || options.candidateMetricsOnly || options.candidateAvatarsOnly;
    const stored = maintainCandidates ? await db.select().from(catalogCandidate) : [];
    const ids = stored.map(({ candidateId }) => candidateId);
    const reviews = ids.length
      ? await db.select().from(catalogReview).where(inArray(catalogReview.candidateId, ids))
        .orderBy(catalogReview.candidateId, catalogReview.version)
      : [];
    const latest = new Map<string, typeof catalogReview.$inferSelect>();
    for (const row of reviews) latest.set(row.candidateId, row);
    const identities = await candidateIdentities(ids);

    // Only rows with a real, schema-valid origin enter the collection queue.
    // Historical decisions without a source stay in review storage for de-duplication.
    const queueItems: Candidate[] = [];
    let skippedOrigins = 0;
    for (const row of stored) {
      if (!Array.isArray(row.origins) || row.origins.length === 0) { skippedOrigins++; continue; }
      const parsed = candidateSchema.safeParse({
        candidateId: row.candidateId,
        identity: row.identity,
        npmPackages: row.npmPackages,
        summary: row.summary,
        topics: row.topics,
        origins: row.origins,
        reviewStatus: "pending",
      });
      if (parsed.success) queueItems.push(parsed.data);
      else skippedOrigins++;
    }
    const queue: Queue = checkQueue({
      schemaVersion: 1,
      items: queueItems,
      queries: collectionState.queries,
    });
    const reviewList: Review[] = [];
    for (const row of stored) {
      const identity = identities[row.candidateId] ?? row.identity;
      const review = toReview(row, latest.get(row.candidateId) ?? null, identity);
      if (review) reviewList.push(review);
    }

    const config = configSchema.parse(await readJson(join(projectRoot, "scripts", "data", "config.json")));
    const fixture = options.fixtures ? fixtureTransport(options.fixtures) : null;
    if (fixture) await fixture.load();
    const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
    const scope = schedulerEnabled() && schedulerCron() === defaultCron ? releasedMetrics(target, +started) : undefined;
    const http = createDailyHttp(config, token, fixture ? fixture.fetch : fetch, collectionState, db, scheduledDownloadIntervalMs);

    // Ready drafts need verified repository metrics before their first release,
    // including source migrations that are not yet in the active baseline.
    const readyDrafts = await db.select().from(catalogPluginRevision)
      .where(eq(catalogPluginRevision.state, "ready"));
    const syncTargets = new Map(target.map(entry => [entry.id, entry]));
    for (const draft of readyDrafts) {
      if (draft.intent !== "publish") continue;
      const parsed = editorialRecord.safeParse({ ...draft.fields, id: draft.pluginId,
        candidateId: draft.sourceCandidateId, publicationStatus: "published", verification: "已收录", mapping: draft.mapping });
      if (parsed.success) {
        const previous = syncTargets.get(draft.pluginId);
        const mapping = parsed.data.mapping;
        if (mapping.repoId !== null && previous?.mapping.repoId !== mapping.repoId) scope?.repositories.add(mapping.repoId);
        if (mapping.npm.state === "confirmed" && previous?.mapping.npm.name !== mapping.npm.name) scope?.versions.add(mapping.npm.name);
        syncTargets.set(draft.pluginId, parsed.data);
      }
    }

    const countRequests = options.countsFile && !restricted
      ? await refreshRepositoryCounts(options.countsFile, target, report, token) : 0;
    const before = structuredClone(snapshot);
    if (options.pluginId) {
      const plugin = syncTargets.get(options.pluginId);
      if (!plugin) throw new Error("PLUGIN_NOT_FOUND");
      await synchronize(snapshot, [plugin], http, config, report, options.due ?? true, started.getTime());
    }
    if (options.downloadsOnly) await refreshPublishedDownloads(snapshot, target.filter(p => !scope || (p.mapping.npm.name && scope.downloads.has(p.mapping.npm.name))), http, report, started.getTime());
    if (!restricted) await synchronize(snapshot, [...syncTargets.values()], http, config, report, options.due ?? true, started.getTime(), scope);
    // Drafts may be published before they become part of the active baseline.
    const drafts = options.discoverCandidates === false
      ? readyDrafts.filter(draft => draft.intent === "publish")
      : await db.select({ mapping: catalogPluginRevision.mapping }).from(catalogPluginRevision)
        .where(inArray(catalogPluginRevision.state, ["editing", "ready"]));
    const urls = [...target.map(({ mapping }) => mapping.repositoryUrl), ...drafts.flatMap(({ mapping }) => typeof mapping?.repositoryUrl === "string" ? [mapping.repositoryUrl] : [])];
    const avatars = options.fixtures || restricted ? { total: 0, succeeded: 0, failed: 0, skipped: 0 }
      : await collectAuthorAvatars(snapshot, urls, { now: started.getTime() });
    const candidateMetrics = options.pluginId || options.candidateAvatarsOnly || options.downloadsOnly ? { due: 0, succeeded: 0 } : await collectCandidateMetrics(snapshot, stored.map(row => row.identity), http, report, started);
    if (discoverCandidates) await discover(queue, reviewList, snapshot, http, config, report, options.due ?? true, started, screened ? item => {
      const { repositoryUrl, subpath, repoId } = item.identity;
      if (!repositoryUrl) return;
      const key = JSON.stringify([repoId ?? repositoryUrl, subpath, item.npmPackages[0] ?? ""]);
      screened.set(key, { repositoryUrl, subpath, repoId, npmPackage: item.npmPackages[0] });
    } : undefined);
    const candidateUrls = [...stored.map(row => row.identity.repositoryUrl), ...queue.items.map(row => row.identity.repositoryUrl)].filter((url): url is string => !!url);
    const candidateAvatars = options.pluginId || options.fixtures || options.candidateMetricsOnly || options.downloadsOnly ? { total: 0, succeeded: 0, failed: 0, skipped: 0 }
      : await collectCandidateAvatars(snapshot, candidateUrls, { now: started.getTime() });
    const next = checkObservations(snapshot);

    const changed = JSON.stringify(canonicalJson(before)) !== JSON.stringify(canonicalJson(next));
    const newObservationId = randomUUID();
    const checkpoint = writeCollectionState(queue.queries, http);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${candidateLockKey})`);
      const erased = new Set((await tx.select().from(catalogErasedIdentity)).map(row => row.digest));
      for (const id of Object.keys(next.plugins)) if (erased.has(erasedDigest("plugin", id))) delete next.plugins[id];
      await tx.insert(catalogObservation).values({
        id: newObservationId,
        runId,
        fingerprint: createHash("sha256").update(JSON.stringify(canonicalJson(next))).digest("hex"),
        snapshot: next,
        capturedAt: new Date(),
      });
      await tx.insert(catalogDiscoveryState).values({
        id: true, observationId: newObservationId, cursor: checkpoint, revision: 1,
      }).onConflictDoUpdate({
        target: catalogDiscoveryState.id,
        set: { observationId: newObservationId, cursor: checkpoint, revision: sql`${catalogDiscoveryState.revision} + 1`, updatedAt: new Date() },
      });
      // Merge discovery results without touching review status or version.
      for (const item of discoverCandidates ? queue.items : []) {
        if (erasedCandidateDigests(item.candidateId, item.identity, item.npmPackages).some(key => erased.has(key))) continue;
        const existing = await findCandidateByAliases(tx, item.identity, item.npmPackages);
        if (existing) {
          const row = existing;
          const origins = [...(row.origins as unknown[]), ...item.origins];
          const unique = origins.filter((value, index) => origins.findIndex((other) => JSON.stringify(other) === JSON.stringify(value)) === index);
          await tx.update(catalogCandidate).set({
            identity: row.identity.repoId === null && item.identity.repoId !== null ? item.identity : row.identity,
            npmPackages: [...new Set([...row.npmPackages, ...item.npmPackages])],
            topics: [...new Set([...row.topics, ...item.topics])].slice(0, 100),
            summary: row.summary || item.summary,
            origins: unique.slice(-50),
            updatedAt: new Date(),
          }).where(eq(catalogCandidate.candidateId, row.candidateId));
        } else {
          await tx.insert(catalogCandidate).values({
            candidateId: item.candidateId,
            identity: item.identity,
            identityKey: candidateIdentityKey(item.identity, item.npmPackages),
            npmPackages: item.npmPackages,
            summary: item.summary,
            topics: item.topics,
            origins: item.origins,
            status: "pending",
            version: 1,
          }).onConflictDoNothing();
        }
      }
    });
    summary = {
      runId,
      ...(options.pluginId ? { pluginId: options.pluginId } : {}),
      collection: changed ? "changed" : "unchanged",
      observationId: newObservationId,
      ...(maintainCandidates ? { candidates: queue.items.length } : {}),
      candidateMetricsEnabled: Boolean(maintainCandidates),
      skippedOrigins,
      ...(screened ? { screeningFailures: report.rows.filter(row => row.operation === "candidate-screen") } : {}),
      newCandidates: report.discovery.reduce((sum, row) => sum + row.added, 0),
      minRepositoryStars: config.minRepositoryStars,
      requests: http.total + countRequests,
      discoverCandidates,
      cooldowns: checkpoint.cooldowns,
      npmDownloads: { ...checkpoint.npmDownloads, cooldownUntil: checkpoint.cooldowns["npm-downloads"] ?? null },
      outcomes: report.totals(),
      // A budget checkpoint can resume immediately. Upstream failures and throttles need their normal retry interval.
      continueAfterBudget: http.total > 0 && report.rows.some(row => row.errorCode === "BUDGET") &&
        report.rows.some(row => row.status === "ok" || row.status === "not-modified") &&
        !report.rows.some(row => row.status === "failed" || row.errorCode === "RATE_LIMIT_DEFERRED") &&
        !avatars.failed && !candidateAvatars.failed,
      avatars,
      candidateMetrics,
      candidateAvatars,
    };
    return summary;
  } catch (error) {
    summary = { ...summary, reason: error instanceof Error ? error.message : "DAILY_FAILED" };
    throw error;
  } finally {
    await releaseCatalogSessionLock(client).catch(() => undefined);
    client.release();
    await saveReport(process.env.DSH_DATA_REPORT_DIR || join(projectRoot, "reports", "data", "catalog"), runId, {
      ...summary, startedAt: started.toISOString(), finishedAt: new Date().toISOString(),
      rows: report.rows, discovery: report.discovery,
    }).catch(() => undefined);
  }
}


async function main() {
  const { values } = parseArgs({ options: { plugin: { type: "string" }, "publish-as": { type: "string" }, due: { type: "boolean" }, fixtures: { type: "string" }, "candidate-metrics-only": { type: "boolean" }, "candidate-avatars-only": { type: "boolean" }, "downloads-only": { type: "boolean" } } });
  try {
    const summary = await runDaily({ pluginId: values.plugin, publishAs: values["publish-as"], due: values.due, fixtures: values.fixtures, candidateMetricsOnly: values["candidate-metrics-only"], candidateAvatarsOnly: values["candidate-avatars-only"], downloadsOnly: values["downloads-only"] });
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "DAILY_FAILED");
    process.exitCode = 1;
  } finally {
    await closeCatalogDatabase().catch(() => undefined);
  }
}

if (process.argv[1]?.endsWith("daily.ts")) main();
