import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { createDailyHttp, readCollectionState, writeCollectionState } from "../../../scripts/catalog/collection-runtime";
import { releasedMetrics, scheduledDownloadIntervalMs } from "../../../scripts/data/collection-batches";
import { checkObservations } from "../../../scripts/data/catalog";
import { deferred, sample, SourceError, type Cooldowns } from "../../../scripts/data/http";
import { Report } from "../../../scripts/data/report";
import { repoSlug, type Config, type Editorial } from "../../../scripts/data/schema";
import { downloadsUrl, npmUrl, githubUrl } from "../../../scripts/data/sources";
import { collectedToday, collectDownloadTargets, collectPluginPackage, missingBatchItem, parseRepositoryForId, transientRetryAt, type DownloadTarget } from "../../../scripts/data/sync";
import { catalogDatabaseOnClient, type CatalogTransaction } from "../catalog/db";
import { catalogDiscoveryState, catalogObservation } from "../catalog/schema";
import { activeBaseline, baselineEditorial } from "../catalog/store";
import { canonicalJson } from "../preview-version";
import { repositorySyncRun, type RunCounts, type RunDetail, type RunStatus } from "./schema";

export type RemainingMetrics = { repositories: number[]; versions: string[]; downloads: string[] };
export type CollectionOptions = { config: Config; fetch?: typeof fetch; token?: string; checkLock?: () => void; batchThrough?: number; remaining?: RemainingMetrics; downloadIntervalMs?: number };

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(canonicalJson(value))).digest("hex");
}

export async function finishRun(tx: CatalogTransaction, id: string, outcome: Partial<typeof repositorySyncRun.$inferInsert>, expected: RunStatus = "running") {
  const [completed] = await tx.update(repositorySyncRun).set({ finishedAt: new Date(), ...outcome })
    .where(and(eq(repositorySyncRun.id, id), eq(repositorySyncRun.status, expected))).returning({ status: repositorySyncRun.status });
  if (!completed) throw new Error("REPOSITORY_RUN_LOST");
}

export async function collectPublishedRepositories(
  db: ReturnType<typeof catalogDatabaseOnClient>, id: string, options: CollectionOptions,
  enqueueContinuation: (readyAt: number, progressed: boolean, remaining?: RemainingMetrics) => Promise<Date | null>,
) {
  const baseline = await activeBaseline(db);
  if (!baseline) {
    await db.transaction((tx) => finishRun(tx, id, { status: "skipped", reasonCode: "NO_BASELINE" }));
    return;
  }
  const [current] = await db.select().from(catalogObservation)
    .orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1);
  const [state] = await db.select().from(catalogDiscoveryState).limit(1);
  const saved = readCollectionState(state?.cursor);
  const snapshot = structuredClone(current?.snapshot ?? baseline.pkg.observation.snapshot);
  const targets = new Map<number, string>();
  const details: RunDetail[] = [];
  const counts: RunCounts & { blocked: number } = { blocked: 0, total: 0, succeeded: 0, unchanged: 0, skipped: 0, failed: 0, deferred: 0, changed: 0 };
  function detail(target: string, code: string, retained?: boolean, pluginId?: string) {
    if (details.length < 50) details.push({ target: target.slice(0, 160), code, retained, pluginId });
  }
  const published = baselineEditorial(baseline.pkg).filter(plugin => plugin.publicationStatus === "published");
  const retry = options.remaining;
  const scope = retry ? {
    repositories: new Set(retry.repositories), versions: new Set(retry.versions), downloads: new Set(retry.downloads),
  } : options.batchThrough === undefined ? null : releasedMetrics(published, options.batchThrough);
  const remainingRepos = new Set<number>();
  const remainingVersions = new Set<string>();
  const remainingDownloads = new Set<string>();
  const npmTargets = published.filter(({ mapping }) => mapping.repoId !== null && mapping.npm.state === "confirmed" && (!scope || scope.versions.has(mapping.npm.name) || scope.downloads.has(mapping.npm.name)));
  const allowedCollectionUrls = new Set<string>();
  for (const { mapping } of npmTargets) {
    const name = mapping.npm.name!;
    const registry = npmUrl(name).href;
    allowedCollectionUrls.add(registry);
    allowedCollectionUrls.add(registry + "/latest");
    allowedCollectionUrls.add(downloadsUrl(name).href);
  }
  for (const plugin of published) {
    const { repoId, repositoryUrl } = plugin.mapping;
    if (repoId === null) {
      if (retry) continue;
      counts.skipped++;
      detail(plugin.id, "MISSING_REPOSITORY_ID");
    } else if ((!scope || scope.repositories.has(repoId)) && !targets.has(repoId)) {
      targets.set(repoId, repoSlug(repositoryUrl) ?? String(repoId));
    }
  }

  const transport: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    const repository = url.origin === "https://api.github.com" && /^\/repositories\/\d+$/.test(url.pathname) && !url.search;
    if (!repository && !allowedCollectionUrls.has(url.href)) {
      throw new SourceError("UNSAFE_REDIRECT");
    }
    return (options.fetch ?? fetch)(input, init);
  };
  const http = createDailyHttp(options.config, options.token, transport, saved, db, options.downloadIntervalMs ?? (scope ? scheduledDownloadIntervalMs : undefined));
  const pendingSources = new Map<keyof Cooldowns, number>();
  function resume(source: keyof Cooldowns, at = 0) {
    pendingSources.set(source, Math.min(pendingSources.get(source) ?? Infinity, at));
  }
  const started = Date.now();
  counts.total = targets.size + counts.skipped;
  let sampled = false;
  async function collectRepository(repoId: number, target: string) {
    const existing = snapshot.repositories[String(repoId)];
    const previous = existing?.repository;
    const nextAttempt = transientRetryAt(previous);
    if (nextAttempt !== null && nextAttempt > started) {
      remainingRepos.add(repoId);
      resume("github-core", nextAttempt);
      counts.deferred++;
      detail(target, previous!.errorCode!, Boolean(previous?.value));
      return;
    }
    const missingCounts = Boolean(previous?.value &&
      (previous.value.forks === undefined || previous.value.openIssuesAndPullRequests === undefined));
    if (previous?.value && !missingCounts && previous.status !== "error" && collectedToday(previous.lastSuccessAt, started)) {
      counts.skipped++;
      return;
    }
    const result = await sample(http, githubUrl("repositories", repoId), previous, (data) => parseRepositoryForId(data, repoId), { revalidateIdentity: missingCounts });
    const code = result.errorCode ?? "INVALID_RESPONSE";
    if (result.status === "error" && deferred(code)) {
      remainingRepos.add(repoId);
      resume("github-core");
      counts.deferred++;
      detail(target, code, Boolean(previous?.value));
      return;
    }
    (snapshot.repositories[String(repoId)] ??= {}).repository = result;
    sampled = true;
    if (result.status === "error") {
      counts.failed++;
      const retryAt = transientRetryAt(result);
      if (retryAt !== null) {
        remainingRepos.add(repoId);
        resume("github-core", retryAt);
      }
      detail(target, code, Boolean(previous?.value));
    } else if (result.status === "not-modified") {
      counts.unchanged++;
    } else {
      counts.succeeded++;
      if (fingerprint(previous?.value ?? null) !== fingerprint(result.value)) counts.changed++;
    }
  }

  const npmReports = new Map<Editorial, Report>();
  const downloads = new Map<Editorial, DownloadTarget>();
  const rateLimitedPackages = new Set<string>();
  const mappingConflicts = new Set<string>();
  const pendingDownloads = new Set<string>();
  async function collectNpm(plugin: Editorial) {
    const report = new Report();
    npmReports.set(plugin, report);
    const target = await collectPluginPackage(snapshot, plugin, http, report, true, started, {
      beforeRequest: url => allowedCollectionUrls.add(url.href), recheckConflicts: false,
    });
    if (target && (!scope || scope.downloads.has(target.name))) downloads.set(plugin, target);
  }

  function countNpm(plugin: Editorial, report: Report) {
    // A registry response that exceeds the size limit may succeed via /latest.
    const outcomes = new Map(report.rows.map(row => [row.operation, row]));
    const name = plugin.mapping.npm.name!;
    const observation = snapshot.plugins[plugin.id];
    const download = observation?.downloads;
    const downloadReleased = !scope || scope.downloads.has(name);
    if (downloadReleased && (!downloads.has(plugin) || observation?.downloadsConflict || download?.status === "error" ||
        download?.value?.name !== name || download.sourceUrl !== downloadsUrl(name).href ||
        !collectedToday(download.lastSuccessAt, started))) pendingDownloads.add(name);
    let mappingBlocked = false;
    for (const row of outcomes.values()) {
      if (row.operation === "downloads" && !downloadReleased) continue;
      counts.total++;
      const previous = row.operation === "downloads" ? download : observation?.npm;
      const waitingAfterError = row.status === "skipped" && row.errorCode === "NOT_DUE" && previous?.status === "error";
      if (row.status === "ok") counts.succeeded++;
      else if (row.status === "not-modified") counts.unchanged++;
      else if (row.status === "skipped" && row.errorCode === "NOT_DUE" && !waitingAfterError) counts.skipped++;
      else {
        const code = waitingAfterError ? previous.errorCode : row.errorCode;
        if (code === "NPM_MAPPING_CONFLICT" || (code === "PACKAGE_IDENTITY_UNVERIFIED" && observation?.npmConflict)) {
          counts.blocked++;
          mappingBlocked = true;
          continue;
        }
        if (row.operation === "downloads" && row.errorCode === "RATE_LIMIT_DEFERRED") rateLimitedPackages.add(row.target);
        const source = code?.startsWith("GITHUB_PROOF_") ? "github-core" : row.operation === "downloads" ? "npm-downloads" : "npm-registry";
        const retryAt = row.status === "deferred" && (deferred(code ?? "") || code === missingBatchItem) ? 0 :
          row.status === "failed" || waitingAfterError ? transientRetryAt(previous) : null;
        if (retryAt !== null) {
          resume(source, retryAt);
          if (row.operation === "package") remainingVersions.add(name);
          // An unverified version may become a valid download target after its retry.
          if (downloadReleased && pendingDownloads.has(name)) remainingDownloads.add(name);
        }
        if (row.status === "failed") counts.failed++;
        else counts.deferred++;
        detail(plugin.id + " / " + row.operation, code ?? "INVALID_RESPONSE", waitingAfterError ? Boolean(previous.value) : row.retained);
      }
    }
    if (mappingBlocked) {
      mappingConflicts.add(name);
      detail(name, "NPM_MAPPING_CONFLICT", undefined, plugin.id);
    }
    sampled ||= report.rows.some(row => row.status === "ok" || row.status === "not-modified" || row.status === "failed" || row.errorCode === missingBatchItem);
  }

  // Share the request budget across sources. After a partial run, untouched targets
  // take precedence over newly sampled ones, including targets that just failed.
  const work = [
    ...Array.from(targets, ([id, target]) => ({
      lastAttempt: snapshot.repositories[String(id)]?.repository?.fetchedAt,
      run: () => collectRepository(id, target),
    })),
    ...npmTargets.map(plugin => {
      const observation = snapshot.plugins[plugin.id];
      const lastAttempt = [observation?.npm?.fetchedAt, observation?.downloads?.fetchedAt]
        .filter((time): time is string => Boolean(time)).sort()[0];
      return { lastAttempt, run: () => collectNpm(plugin) };
    }),
  ];
  const oldest = work.reduce((min, item) => item.lastAttempt && item.lastAttempt < min ? item.lastAttempt : min, new Date(started).toISOString());
  work.sort((a, b) => (a.lastAttempt ?? oldest).localeCompare(b.lastAttempt ?? oldest));
  for (const item of work) {
    options.checkLock?.();
    await item.run();
  }

  for (const [plugin, target] of downloads) {
    if (snapshot.repositories[String(plugin.mapping.repoId)]?.repository?.errorCode === "REPOSITORY_ID_CHANGED") {
      target.report.skip("downloads", "npm-downloads", target.name, "REPOSITORY_ID_CHANGED", true);
      downloads.delete(plugin);
    }
  }
  await collectDownloadTargets([...downloads.values()], http, true, started, url => {
    options.checkLock?.();
    allowedCollectionUrls.add(url.href);
  });
  options.checkLock?.();
  for (const [plugin, report] of npmReports) countNpm(plugin, report);
  counts.npmDownload429 = http.responses429["npm-downloads"] ?? 0;
  counts.npmRateLimitedPackages = rateLimitedPackages.size;
  counts.npmDownloadPackages = new Set(npmTargets.map(plugin => plugin.mapping.npm.name!).filter(name => !scope || scope.downloads.has(name))).size;
  counts.npmDownloadPendingPackages = pendingDownloads.size;
  counts.npmMappingConflictPackages = mappingConflicts.size;

  const next = sampled ? checkObservations(snapshot) : null;
  const now = Date.now();
  const checkpoint = writeCollectionState(saved.queries, http, now);
  counts.npmDownloadIntervalMs = checkpoint.npmDownloads.intervalMs;
  counts.npmDownload429Streak = checkpoint.npmDownloads.consecutive429;
  counts.npmDownloadCooldownUntil = checkpoint.cooldowns["npm-downloads"] ?? null;
  const cooldown = Math.max(http.cooldowns["github-core"] ?? 0, http.cooldowns["npm-registry"] ?? 0, http.cooldowns["npm-downloads"] ?? 0);
  const limitsChanged = fingerprint(checkpoint.cooldowns) !== fingerprint(saved.cooldowns) ||
    fingerprint(checkpoint.npmDownloads) !== fingerprint(saved.npmDownloads);
  const hasWork = counts.succeeded + counts.unchanged + counts.failed + counts.deferred > 0;
  const hasTargets = targets.size > 0 || npmTargets.length > 0;
  const reasonCode = counts.failed || counts.deferred ? "INCOMPLETE" : counts.blocked ? "NPM_MAPPING_REVIEW" : counts.total === 0 ? "NO_TARGETS" :
    !hasTargets ? "NO_ELIGIBLE_REPOSITORIES" : !hasWork ? "NOT_DUE" : null;

  await db.transaction(async (tx) => {
    let observationId = current?.id ?? state?.observationId ?? null;
    if (next) {
      observationId = randomUUID();
      await tx.insert(catalogObservation).values({
        id: observationId, runId: id, snapshot: next, fingerprint: fingerprint(next), capturedAt: new Date(),
      });
    }
    if (next || limitsChanged) {
      await tx.insert(catalogDiscoveryState).values({ id: true, observationId, cursor: checkpoint, revision: 1 })
        .onConflictDoUpdate({
          target: catalogDiscoveryState.id,
          set: { observationId, cursor: checkpoint, revision: sql`${catalogDiscoveryState.revision} + 1`, updatedAt: new Date() },
        });
    }
    // The queue write uses this transaction's connection. A continuation can
    // only see committed samples and cooldowns, even if the worker restarts.
    let completionReason = reasonCode;
    if (pendingSources.size) {
      const readyAt = Math.min(...Array.from(pendingSources, ([source, at]) => Math.max(at, http.cooldowns[source] ?? now)));
      const nextAttempt = await enqueueContinuation(readyAt, counts.succeeded + counts.unchanged > 0, scope ? {
        repositories: [...remainingRepos], versions: [...remainingVersions], downloads: [...remainingDownloads],
      } : undefined);
      completionReason = nextAttempt ? "CONTINUATION_SCHEDULED" : "CONTINUATION_STALLED";
      if (nextAttempt) counts.continuationAt = nextAttempt.getTime();
    }
    await finishRun(tx, id, {
      status: counts.failed || counts.deferred || counts.blocked ? "partial" : hasTargets ? "succeeded" : "skipped",
      reasonCode: completionReason, counts, details, requests: http.total,
      observationId, baselineReleaseId: baseline.release.id, cooldownUntil: cooldown > now ? new Date(cooldown) : null,
    });
  });
}
