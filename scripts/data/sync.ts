import type { releasedMetrics } from "./collection-batches";
import { shanghaiDay } from "../../src/lib/collection-date";
import type { Config, Editorial, Observations } from "./schema";
import { identityKey, mappedFiles, repoSlug } from "./schema";
import { deferred, readSample, sample, SourceError, type HttpClient, type Sample } from "./http";
import { Report } from "./report";
import {
  confirmNoStableRelease, downloadBatchSize, downloadsBatchUrl, downloadsUrl, githubUrl, npmUrl, parseDownloads, parseFile, parseHead, parseCollectedNpm, parseRelease, parseRepository,
} from "./sources";

const hour = 3600000;
const day = hour * 24;
export const intervals = { daily: day, weekly: 7 * day, editorial: 30 * day, dailyStale: 3 * day, weeklyStale: 14 * day };

export function ageAt(date: string | null | undefined, now: number) {
  return date ? now - Date.parse(date) : Infinity;
}

export function collectedToday(lastSuccessAt: string | null | undefined, now: number) {
  return Boolean(lastSuccessAt && shanghaiDay(lastSuccessAt) >= shanghaiDay(new Date(now).toISOString()));
}

// Use the same persisted attempt time for admission and for queue scheduling.
export function transientRetryAt(sample: Sample<unknown> | undefined) {
  if (sample?.status !== "error" || !["TIMEOUT", "HTTP_408", "NETWORK", "UPSTREAM", "INVALID_RESPONSE", "GITHUB_PROOF_UNAVAILABLE"].includes(sample.errorCode ?? "")) return null;
  return Date.parse(sample.fetchedAt) + hour;
}

function due(sample: Sample<unknown> | undefined, interval: number, now: number) {
  const retryAt = transientRetryAt(sample);
  if (retryAt !== null) return now >= retryAt;
  if (sample?.status === "error") return ageAt(sample.fetchedAt, now) >= hour || (interval === day && !collectedToday(sample.fetchedAt, now));
  return interval === day ? !collectedToday(sample?.lastSuccessAt, now) : ageAt(sample?.lastSuccessAt, now) >= interval;
}

type Repo = Observations["repositories"][string];
export function parseRepositoryForId(data: unknown, repoId: number) {
  const value = parseRepository(data);
  if (value.repoId !== repoId) throw new SourceError("REPOSITORY_ID_CHANGED");
  return value;
}

type PluginSample = Observations["plugins"][string];

function newPlugin(plugin: Editorial): PluginSample {
  return { identity: identityKey(plugin.mapping), npmName: plugin.mapping.npm.name, files: {} };
}

export type DownloadTarget = { current: PluginSample; name: string; report: Report };

export const missingBatchItem = "DOWNLOAD_BATCH_ITEM_MISSING";

function downloadBatchMember(data: unknown, name: string) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new SourceError("INVALID_RESPONSE");
  const item = Object.hasOwn(data, name) ? (data as Record<string, unknown>)[name] : null;
  if (item == null) throw new SourceError(missingBatchItem);
  return item;
}

export async function collectDownloadTargets(
  targets: DownloadTarget[], client: HttpClient, onlyDue: boolean, now: number,
  beforeRequest?: (url: URL) => void,
) {
  const byName = new Map<string, DownloadTarget[]>();
  for (const target of targets) {
    const { current, name, report } = target;
    const previous = current.downloads;
    if (onlyDue && previous?.errorCode !== missingBatchItem && previous?.sourceUrl === downloadsUrl(name).href &&
      !due(previous, intervals.daily, now)) {
      report.skip("downloads", "npm-downloads", name, "NOT_DUE");
      continue;
    }
    const group = byName.get(name) ?? [];
    group.push(target);
    byName.set(name, group);
  }

  const ordinary: string[] = [];
  const singles: string[] = [];
  for (const [name, group] of byName) {
    // If a bulk result omitted a package, verify it individually on the next pass.
    if (name.startsWith("@") || group.some(t => t.current.downloads?.errorCode === missingBatchItem)) singles.push(name);
    else ordinary.push(name);
  }
  const batches: string[][] = [];
  for (let i = 0; i < ordinary.length; i += downloadBatchSize) batches.push(ordinary.slice(i, i + downloadBatchSize));
  for (const name of singles) batches.push([name]);

  for (const names of batches) {
    const bulk = names.length > 1;
    const url = bulk ? downloadsBatchUrl(names) : downloadsUrl(names[0]);
    beforeRequest?.(url);
    // Only a single package with a single cached sample can send its own validators.
    const shared = bulk || byName.get(names[0])!.length > 1 ? client.json(url) : undefined;
    for (const name of names) {
      const source = downloadsUrl(name);
      for (const { current, report } of byName.get(name)!) {
        const previous = current.downloads;
        const conflict = current.downloadsConflict || previous?.errorCode === "NPM_MAPPING_CONFLICT";
        const result = await readSample(source, previous, data => parseDownloads(data, name), async validators => {
          if (!shared) return client.json(source, validators);
          const { status, data } = await shared;
          if (status === 304) throw new SourceError("CACHE_MISS_304");
          return { status, data: bulk ? downloadBatchMember(data, name) : data };
        }, conflict);
        if (result.errorCode === missingBatchItem) {
          report.skip("downloads", "npm-downloads", name, missingBatchItem, true);
        } else {
          report.record("downloads", "npm-downloads", name, result);
        }
        if (deferred(result.errorCode ?? "")) continue;
        current.downloads = result;
        current.downloadsConflict = result.errorCode === "NPM_MAPPING_CONFLICT" || (conflict && result.status !== "ok") || undefined;
      }
    }
  }
}

export async function refreshPublishedDownloads(snapshot: Observations, plugins: Editorial[], client: HttpClient, report: Report, now: number) {
  const targets: DownloadTarget[] = [];
  for (const { id, mapping } of plugins) {
    const current = snapshot.plugins[id];
    if (mapping.npm.state !== "confirmed" || current?.identity !== identityKey(mapping) ||
        current.npmName !== mapping.npm.name || current.npm?.value?.name !== mapping.npm.name ||
        current.npmConflict || current.npm.errorCode === "NPM_MAPPING_CONFLICT" ||
        snapshot.repositories[String(mapping.repoId)]?.repository?.errorCode === "REPOSITORY_ID_CHANGED") continue;
    targets.push({ current, name: mapping.npm.name, report });
  }
  await collectDownloadTargets(targets, client, true, now);
}

function dueFetcher(client: HttpClient, report: Report, onlyDue: boolean, now: number) {
  return async function fetchValue<T>(
    operation: string, source: string, target: string, url: URL, previous: Sample<T> | undefined,
    parse: (data: unknown) => T | Promise<T>, interval: number, needed = false, maxBytes?: number, revalidateIdentity = false, missing?: () => Promise<T>,
  ) {
    if (onlyDue && !needed && !due(previous, interval, now) && !(missing && ["HTTP_404", "RELEASE_UNCONFIRMED"].includes(previous?.errorCode ?? ""))) {
      report.skip(operation, source, target, "NOT_DUE");
      return previous;
    }
    let result = await sample(client, url, previous, parse, { maxBytes, revalidateIdentity });
    if (missing && result.errorCode === "HTTP_404") {
      result = await readSample(url, previous, missing, async () => ({ status: 200, data: null }));
    }
    report.record(operation, source, target, result);
    // A skipped budget or active cooldown is not a new observation.
    return deferred(result.errorCode ?? "") ? previous : result;
  };
}

export async function collectPluginPackage(
  snapshot: Observations, plugin: Editorial, client: HttpClient, report: Report, onlyDue: boolean, now: number,
  { beforeRequest, recheckConflicts = true }: { beforeRequest?: (url: URL) => void; recheckConflicts?: boolean } = {},
) {
  const { mapping, id } = plugin;
  const npm = mapping.npm;
  if (npm.state !== "confirmed") return;
  let current = snapshot.plugins[id];
  if (!current || current.identity !== identityKey(mapping) || current.npmName !== npm.name) {
    current = snapshot.plugins[id] = newPlugin(plugin);
  }
  const repo = snapshot.repositories[String(mapping.repoId)]?.repository;
  const fetchValue = dueFetcher(client, report, onlyDue, now);
  if (repo?.errorCode === "REPOSITORY_ID_CHANGED") {
    report.skip("package", "npm", id, "REPOSITORY_ID_CHANGED");
    return;
  }
  const urls = [mapping.repositoryUrl, ...(repo?.value ? [repo.value.canonicalRepositoryUrl] : [])];
  const npmConflict = current.npmConflict || current.npm?.errorCode === "NPM_MAPPING_CONFLICT";
  const forceRecheck = recheckConflicts && npmConflict;
  const lastNpm = current.npm;
  const packageUrl = npmUrl(npm.name);
  const latestUrl = new URL(packageUrl.href + "/latest");
  let proofUnavailable = false;
  const readGithub = async (url: URL) => {
    beforeRequest?.(url);
    try {
      return (await client.json(url)).data;
    } catch (error) {
      if (error instanceof SourceError && error.code === "HTTP_404") return null;
      proofUnavailable = true;
      if (error instanceof SourceError && error.code === "RATE_LIMIT_DEFERRED") throw new SourceError("GITHUB_PROOF_RATE_LIMIT");
      if (error instanceof SourceError && ["TIMEOUT", "NETWORK", "UPSTREAM"].includes(error.code))
        throw new SourceError("GITHUB_PROOF_UNAVAILABLE");
      throw error;
    }
  };
  if (lastNpm?.sourceUrl !== latestUrl.href && lastNpm?.errorCode !== "RESPONSE_TOO_LARGE") {
    current.npm = await fetchValue(
      "package", "npm", npm.name, packageUrl, lastNpm,
      (data) => parseCollectedNpm(data, false, mapping, urls, readGithub), intervals.daily, forceRecheck, undefined, npmConflict,
    );
  }
  if (lastNpm?.sourceUrl === latestUrl.href || current.npm?.errorCode === "RESPONSE_TOO_LARGE") {
    current.npm = await fetchValue(
      "package", "npm", npm.name, latestUrl, current.npm,
      (data) => parseCollectedNpm(data, true, mapping, urls, readGithub), intervals.daily,
      current.npm?.errorCode === "RESPONSE_TOO_LARGE" || forceRecheck, undefined, npmConflict,
    );
  }
  current.npmConflict = current.npm?.errorCode === "NPM_MAPPING_CONFLICT" ||
    (npmConflict && (current.npm === lastNpm || current.npm?.status !== "ok")) || undefined;
  if (proofUnavailable || current.npmConflict || current.npm?.errorCode === "GITHUB_PROOF_UNAVAILABLE" || current.npm?.value?.name !== npm.name) {
    report.skip("downloads", "npm-downloads", npm.name, "PACKAGE_IDENTITY_UNVERIFIED", true);
    return;
  }
  return { current, name: npm.name, report };
}

export async function synchronize(
  snapshot: Observations, plugins: Editorial[], client: HttpClient,
  config: Config, report: Report, onlyDue = false, now = Date.now(), scope?: ReturnType<typeof releasedMetrics>,
) {
  const fetchValue = dueFetcher(client, report, onlyDue, now);

  const repositories = new Map<number, Repo>();
  const changedRepos = new Set<number>();
  for (const plugin of plugins) {
    const { mapping, id } = plugin;
    const previous = snapshot.plugins[id];
    if (!previous || previous.identity !== identityKey(mapping) || previous.npmName !== mapping.npm.name) {
      snapshot.plugins[id] = newPlugin(plugin);
    }
    if (!mapping.repoId || repositories.has(mapping.repoId)) continue;
    const repoId = mapping.repoId;
    const repo = snapshot.repositories[String(repoId)] ??= {};
    repositories.set(repoId, repo);
    if (scope && !scope.repositories.has(repoId)) continue;
    const slug = repoSlug(mapping.repositoryUrl)!;
    // The numeric endpoint keeps working after repository transfers.
    const previousPushedAt = repo.repository?.value?.repositoryPushedAt;
    const missingCounts = Boolean(repo.repository?.value &&
      (repo.repository.value.forks === undefined || repo.repository.value.openIssuesAndPullRequests === undefined));
    repo.repository = await fetchValue(
      "repository", "github", slug, githubUrl("repositories", repoId), repo.repository,
      (data) => parseRepositoryForId(data, repoId), intervals.daily,
      missingCounts && repo.repository?.status !== "error", undefined, missingCounts,
    );
    if (repo.repository?.value && previousPushedAt !== repo.repository.value.repositoryPushedAt) changedRepos.add(repoId);
  }

  const downloads: DownloadTarget[] = [];
  // Fetch changing version/download data before the weekly file and release checks.
  for (const plugin of plugins) {
    const { mapping, id } = plugin;
    const npm = mapping.npm;
    if (npm.state !== "confirmed") {
      report.skip("mapping", "npm", id, npm.state === "none" ? "NO_NPM_PACKAGE" : "UNCONFIRMED_NPM");
      continue;
    }

    if (scope && !scope.versions.has(npm.name)) continue;
    const target = await collectPluginPackage(snapshot, plugin, client, report, onlyDue, now);
    if (target && (!scope || scope.downloads.has(target.name))) downloads.push(target);
  }
  await collectDownloadTargets(downloads, client, onlyDue, now);

  for (const [repoId, repo] of repositories) {
    if (!repo.repository?.value || ["REPOSITORY_ID_CHANGED", "HTTP_404"].includes(repo.repository.errorCode ?? "")) continue;
    const [owner, name] = repoSlug(repo.repository.value.canonicalRepositoryUrl)!.split("/");
    repo.release = await fetchValue(
      "release", "github", owner + "/" + name, githubUrl("repos", owner, name, "releases", "latest"),
      repo.release, parseRelease, intervals.weekly, changedRepos.has(repoId), undefined, false,
      () => confirmNoStableRelease(githubUrl("repos", owner, name, "releases"), async url => (await client.json(url)).data),
    );
  }

  const groups = new Map<string, Editorial[]>();
  for (const plugin of plugins) {
    if (!plugin.mapping.repoId) continue;
    const key = JSON.stringify([plugin.mapping.repoId, plugin.mapping.branch ?? null]);
    const rows = groups.get(key) ?? [];
    rows.push(plugin);
    groups.set(key, rows);
  }
  for (const rows of groups.values()) {
    const { repoId, branch: reviewedBranch } = rows[0].mapping;
    const repo = repositories.get(repoId!)!;
    if (!repo.repository?.value || ["REPOSITORY_ID_CHANGED", "HTTP_404"].includes(repo.repository.errorCode ?? "")) {
      for (const entry of rows) report.skip("files", "github", entry.id, "REPOSITORY_UNAVAILABLE", true);
      continue;
    }
    const location = repoSlug(repo.repository.value.canonicalRepositoryUrl)!;
    const [owner, name] = location.split("/");
    const branch = reviewedBranch ?? repo.repository.value.defaultBranch;
    const releaseTag = repo.release?.value?.tag ?? undefined;
    const pending = rows.filter(({ id, mapping }) => {
      const current = snapshot.plugins[id];
      return !onlyDue || current.npm?.value?.version !== current.filesVersion ||
        releaseTag !== current.filesReleaseTag ||
        mappedFiles(mapping).some((path) => due(current.files[path], intervals.weekly, now));
    });
    if (pending.length === 0) {
      report.skip("files", "github", location, "NOT_DUE");
      continue;
    }

    const headUrl = githubUrl("repos", owner, name, "commits", branch);
    // Resolve the branch again whenever a file needs checking, including a version-triggered review.
    const branchHeads = reviewedBranch ? (repo.branchHeads ??= {}) : undefined;
    const previousHead = branchHeads ? branchHeads[branch] : repo.head;
    const head = await fetchValue("head", "github", location, headUrl, previousHead, parseHead, intervals.weekly, true);
    if (head) {
      if (branchHeads) branchHeads[branch] = head;
      else repo.head = head;
    }
    if (!head?.value || head.status === "error" || ageAt(head.lastSuccessAt, now) > config.timeBudgetMs) {
      for (const entry of pending) report.skip("files", "github", entry.id, "HEAD_UNAVAILABLE", true);
      continue;
    }
    const sha = head.value.sha;
    const files = new Map<string, PluginSample["files"][string]>();
    for (const { mapping, id } of pending) {
      const current = snapshot.plugins[id];
      const version = current.npm?.value?.version;
      const versionChanged = version !== current.filesVersion || releaseTag !== current.filesReleaseTag;
      let complete = true;
      for (const path of mappedFiles(mapping)) {
        const previous = files.get(path) ?? current.files[path];
        if (files.has(path)) {
          current.files[path] = previous;
          complete &&= previous.status !== "error";
          continue;
        }
        const url = githubUrl("repos", owner, name, "contents", ...path.split("/"));
        url.searchParams.set("ref", sha);
        const result = await fetchValue(
          "file", "github", location + "/" + path, url, previous,
          (data) => parseFile(data, path, sha, config.maxFileBytes), intervals.weekly,
          versionChanged || previous?.value?.commitSha !== sha, Math.ceil(config.maxFileBytes * 1.5) + 65536,
        );
        if (result) {
          current.files[path] = result;
          files.set(path, result);
        }
        complete &&= !!result?.value && result.status !== "error" && result.value.commitSha === sha;
      }
      if (complete) {
        current.filesVersion = version;
        current.filesReleaseTag = releaseTag;
      }
    }
  }


  return snapshot;
}
