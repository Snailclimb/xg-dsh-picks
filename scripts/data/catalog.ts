import { assertPublicationEligibility } from "./publication-eligibility";
import { shanghaiDay } from "../../src/lib/collection-date";
import { z } from "zod";
import type { Catalog } from "../../src/data/catalog-types";
import { catalogSchema, editorialRecord, identityKey, observationsSchema, reviews, type Editorial, type Observations, type Review } from "./schema";
import { readJson, writeJson } from "./storage";

const unique = (values: string[], label: string) => {
  if (new Set(values).size !== values.length) throw new Error("重复记录：" + label);
};

export function checkEditorial(input: unknown, rawReviews: unknown) {
  const entries = z.array(editorialRecord).parse(input);
  const audit = reviews.parse(rawReviews);
  unique(entries.map(({ id }) => id), "插件 ID");
  unique(entries.map(({ mapping }) => identityKey(mapping)), "仓库与子路径");
  unique(entries.flatMap(({ mapping }) => mapping.npm.name ? [mapping.npm.name] : []), "npm 包映射");
  unique(entries.map(({ mapping }) => mapping.repositoryUrl.toLowerCase() + ":" + mapping.subpath), "仓库 URL 与子路径");
  unique(audit.map(({ candidateId }) => candidateId), "候选审核 ID");
  unique(audit.filter(({ status }) => status === "approved").map(({ pluginId }) => pluginId!), "批准的插件 ID");
  const approved = new Map(audit.filter(({ status }) => status === "approved").map((row) => [row.candidateId, row]));
  for (const entry of entries) {
    if (entry.publicationStatus !== "published") continue;
    const decision = approved.get(entry.candidateId);
    if (!decision || decision.pluginId !== entry.id ||
        identityKey(decision.identity) !== identityKey(entry.mapping) ||
        decision.npmPackage !== entry.mapping.npm.name) {
      throw new Error("发布条目缺少一致的人工审核：" + entry.id);
    }
  }
  return { entries, reviews: audit };
}

export function checkObservations(input: unknown) {
  const snapshot = observationsSchema.parse(input);
  for (const [id, repository] of Object.entries(snapshot.repositories)) {
    if (repository.repository?.value && String(repository.repository.value.repoId) !== id) throw new Error("仓库快照 ID 不一致");
    if (repository.discovery && String(repository.discovery.repoId) !== id) throw new Error("发现指标仓库 ID 不一致");
  }
  for (const plugin of Object.values(snapshot.plugins)) {
    if ([plugin.npm?.value, plugin.downloads?.value].some((source) => source && source.name !== plugin.npmName)) {
      throw new Error("npm 快照与映射不一致");
    }
    for (const [path, sample] of Object.entries(plugin.files)) {
      if (sample.value?.path && sample.value.path !== path) throw new Error("仓库文件路径不一致");
    }
  }
  return snapshot;
}

export function published(entries: Editorial[]) {
  return entries.filter(({ publicationStatus }) => publicationStatus === "published");
}

export function observedNpm(mapping: Editorial["mapping"], observation: Observations["plugins"][string] | undefined) {
  const current = observation?.identity === identityKey(mapping) && observation.npmName === mapping.npm.name ? observation : undefined;
  const manifestPath = [mapping.subpath, "package.json"].filter(Boolean).join("/");
  const file = current?.files[manifestPath];
  const conflict = current?.npmConflict || current?.downloadsConflict || current?.npm?.errorCode === "NPM_MAPPING_CONFLICT" ||
    current?.downloads?.errorCode === "NPM_MAPPING_CONFLICT" ||
    (file?.value && file.value.packageName !== mapping.npm.name);
  const npm = mapping.npm.state === "confirmed" && !conflict ? current?.npm : undefined;
  // A successful version lookup establishes the package identity before download counts are publishable.
  const downloads = npm?.value ? current?.downloads : undefined;
  return {
    state: mapping.npm.state === "confirmed" && conflict ? "conflict" : mapping.npm.state,
    name: mapping.npm.name,
    version: npm?.value && npm.lastSuccessAt ? {
      version: npm.value.version, publishedAt: npm.value.publishedAt, lastSuccessAt: npm.lastSuccessAt,
    } : null,
    downloads: downloads?.value && downloads.lastSuccessAt ? {
      ...(downloads.value.weeks && { weeks: downloads.value.weeks }),
      ...(downloads.value.priorWeeks && { priorWeeks: downloads.value.priorWeeks }),
      count: downloads.value.count, start: downloads.value.start, end: downloads.value.end, lastSuccessAt: downloads.lastSuccessAt,
    } : null,
  } as const;
}

export function compileCatalog(entries: Editorial[], review: Review[], input: Observations, generatedAt = new Date().toISOString()): Catalog {
  const { entries: safeEntries } = checkEditorial(entries, review);
  const snapshot = checkObservations(input);
  const plugins = published(safeEntries).map(({ mapping, candidateId, publicationStatus, ...editorial }) => {
    // Candidate decisions and collection diagnostics remain private to the data pipeline.
    void candidateId;
    void publicationStatus;
    const approvedPath = mapping.subpath ? { subpath: mapping.subpath } : {};
    const repo = snapshot.repositories[String(mapping.repoId)]?.repository;
    const observation = snapshot.plugins[editorial.id];
    return {
      ...editorial, ...approvedPath,
      addedAt: editorial.addedAt ?? review.find(item => item.pluginId === editorial.id && item.status === "approved")?.reviewedAt,
      repositoryUrl: repo?.value?.canonicalRepositoryUrl ?? mapping.repositoryUrl,
      metrics: {
        github: repo?.value && repo.lastSuccessAt ? {
          stars: repo.value.stars, ...(repo.value.archived ? { archived: true } : {}), pushedAt: repo.value.repositoryPushedAt, lastSuccessAt: repo.lastSuccessAt,
          ...(repo.value.forks !== undefined ? { forks: repo.value.forks } : {}),
          ...(repo.value.openIssuesAndPullRequests !== undefined ? { openIssuesAndPullRequests: repo.value.openIssuesAndPullRequests } : {}),
        } : null,
        npm: observedNpm(mapping, observation),
      },
    };
  });
  return catalogSchema.parse({ schemaVersion: 1, generatedAt, plugins });
}

export async function publishCatalog(path: string, entries: Editorial[], review: Review[], snapshot: Observations, editorialPath?: string) {
  checkEditorial(entries, review);
  checkObservations(snapshot);
  assertPublicationEligibility(entries, snapshot);
  const previous = catalogSchema.safeParse(await readJson(path, null));
  const dates = new Map(previous.success ? previous.data.plugins.map(plugin => [plugin.id, plugin.addedAt]) : []);
  const generatedAt = new Date().toISOString();
  const frozen = entries.map(entry => ({ ...entry, addedAt: dates.get(entry.id) ?? entry.addedAt ??
    (dates.has(entry.id) ? review.find(item => item.pluginId === entry.id && item.status === "approved")?.reviewedAt : undefined) ??
    (entry.publicationStatus === "published" ? shanghaiDay(generatedAt) : undefined) }));
  const next = compileCatalog(frozen, review, snapshot, generatedAt);
  // Persist dates even for unpublished entries so republishing preserves first collection.
  if (editorialPath) await writeJson(editorialPath, frozen);
  if (previous.success && JSON.stringify(previous.data.plugins) === JSON.stringify(next.plugins)) return previous.data;
  await writeJson(path, next);
  return next;
}
