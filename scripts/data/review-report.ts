import type { Editorial, Observations } from "./schema";
import { mappedFiles } from "./schema";
import { ageAt, intervals } from "./sync";
import type { Sample } from "./http";

type Difference = { before: string | null; after: string | null };
type ReviewItem = { pluginId: string; source: string; reason: string; detectedAt: string; change?: Difference };

export function reviewReport(entries: Editorial[], before: Observations, snapshot: Observations, existing: unknown, now = new Date().toISOString()) {
  const next = new Map<string, ReviewItem>();
  const time = Date.parse(now);

  function add(pluginId: string, source: string, reason: string, change?: Difference) {
    const key = JSON.stringify([pluginId, source, reason]);
    next.set(key, next.get(key) ?? { pluginId, source, reason, detectedAt: now, change });
  }

  for (const plugin of entries) {
    const { id, mapping } = plugin;
    const repo = snapshot.repositories[String(mapping.repoId)];
    const previousRepo = before.repositories[String(mapping.repoId)];
    const data = snapshot.plugins[id];
    const previous = before.plugins[id];
    if (mapping.npm.state === "unknown") add(id, "npm", "NPM_MAPPING_UNKNOWN");
    if (data?.npmConflict) add(id, "npm", "NPM_MAPPING_CONFLICT");
    if (data?.downloadsConflict) add(id, "npm-downloads", "NPM_MAPPING_CONFLICT");
    if (ageAt(plugin.sourceCheckedAt + "T00:00:00+08:00", time) >= intervals.editorial) add(id, "editorial", "EDITORIAL_REVIEW_DUE");
    if (repo?.repository?.value?.archived) add(id, "github", "REPOSITORY_ARCHIVED");
    if (repo?.repository?.value && repo.repository.value.canonicalRepositoryUrl.toLowerCase() !== mapping.repositoryUrl.toLowerCase()) {
      add(id, "github", "REPOSITORY_REDIRECTED", { before: mapping.repositoryUrl, after: repo.repository.value.canonicalRepositoryUrl });
    }
    for (const [label, sample, limit] of [
      ["github", repo?.repository, intervals.dailyStale],
      ["head", mapping.branch ? repo?.branchHeads?.[mapping.branch] : repo?.head, intervals.weeklyStale],
      ["release", repo?.release, intervals.weeklyStale],
      ["npm", data?.npm, intervals.dailyStale],
      ["npm-downloads", data?.downloads, intervals.dailyStale],
    ] as [string, Sample<unknown> | undefined, number][]) {
      if (!sample) continue;
      if (sample.status === "error") add(id, label, sample.errorCode ?? "SOURCE_ERROR");
      if (sample.lastSuccessAt && ageAt(sample.lastSuccessAt, time) >= limit) add(id, label, "SOURCE_STALE");
    }
    if (previous?.npm?.value && data?.npm?.value && previous.npm.value.version !== data.npm.value.version) {
      add(id, "npm", "NPM_VERSION_CHANGED", { before: previous.npm.value.version, after: data.npm.value.version });
    }
    if (previousRepo?.release?.value && repo?.release?.value && previousRepo.release.value.tag !== repo.release.value.tag) {
      add(id, "release", "REPOSITORY_RELEASE_CHANGED", { before: previousRepo.release.value.tag, after: repo.release.value.tag });
    }
    const manifestPath = [mapping.subpath, "package.json"].filter(Boolean).join("/");
    for (const path of mappedFiles(mapping)) {
      const sample = data?.files[path];
      const old = previous?.files[path];
      if (sample?.errorCode) add(id, path, sample.errorCode);
      if (sample?.lastSuccessAt && ageAt(sample.lastSuccessAt, time) >= intervals.weeklyStale) add(id, path, "SOURCE_STALE");
      if (old?.value && sample?.value && old.value.hash !== sample.value.hash) {
        add(id, path, "FILE_CHANGED", { before: old.value.hash, after: sample.value.hash });
      }
      if (path === manifestPath && mapping.npm.state === "confirmed" && sample?.value?.packageName !== undefined &&
          sample.value.packageName !== mapping.npm.name) add(id, path, "NPM_MAPPING_CONFLICT");
    }
  }

  // Keep change notices across runs until a maintainer removes the handled entry.
  if (Array.isArray(existing)) {
    const persistent = new Set(["FILE_CHANGED", "NPM_VERSION_CHANGED", "REPOSITORY_RELEASE_CHANGED"]);
    for (const item of existing) {
      if (!item || !entries.some(({ id }) => id === item.pluginId) || !persistent.has(item.reason) ||
          typeof item.source !== "string" || typeof item.detectedAt !== "string") continue;
      const key = JSON.stringify([item.pluginId, item.source, item.reason]);
      const previous = item.change;
      const valid = previous && [previous.before, previous.after].every((value) => value === null || typeof value === "string");
      const latest = next.get(key)?.change;
      const change = latest
        ? { before: valid ? previous.before : latest.before, after: latest.after }
        : valid ? { before: previous.before, after: previous.after } : undefined;
      next.set(key, { pluginId: item.pluginId, source: item.source, reason: item.reason, detectedAt: item.detectedAt, change });
    }
  }
  return [...next.values()];
}
