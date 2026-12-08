import { z } from "zod";
import { count, instant, type CandidateRepositoryMetrics, type Identity, type Observations } from "./schema";

const githubMetrics = z.object({
  stargazers_count: count,
  archived: z.boolean(),
  pushed_at: z.unknown().optional(),
  license: z.unknown().optional(),
});

// Search and detail endpoints both return these fields. Optional hints do
// not invalidate an otherwise usable observation.
export function readCandidateMetrics(data: unknown, identity: {
  repoId: number; repositoryUrl: string;
}, observedAt: string): CandidateRepositoryMetrics | null {
  const parsed = githubMetrics.safeParse(data);
  if (!parsed.success) return null;
  const raw = parsed.data;
  const pushed = instant.nullable().safeParse(raw.pushed_at);
  const license = z.object({ spdx_id: z.string().nullable() }).nullable().safeParse(raw.license);
  return {
    repoId: identity.repoId,
    canonicalRepositoryUrl: identity.repositoryUrl,
    observedAt,
    stars: raw.stargazers_count,
    archived: raw.archived,
    ...(pushed.success ? { repositoryPushedAt: pushed.data } : {}),
    ...(license.success ? { license: license.data?.spdx_id ?? null } : {}),
  };
}

export function candidateMetricsIndex(snapshot?: Observations | null) {
  const byId = new Map<number, CandidateRepositoryMetrics>();
  const byUrl = new Map<string, CandidateRepositoryMetrics>();

  function index(metrics: CandidateRepositoryMetrics, url = metrics.canonicalRepositoryUrl) {
    const existing = byId.get(metrics.repoId);
    if (!existing || Date.parse(existing.observedAt) <= Date.parse(metrics.observedAt)) byId.set(metrics.repoId, metrics);
    const key = url.toLowerCase();
    const previous = byUrl.get(key);
    if (!previous || Date.parse(previous.observedAt) <= Date.parse(metrics.observedAt)) byUrl.set(key, metrics);
  }

  for (const { repository, discovery } of Object.values(snapshot?.repositories ?? {})) {
    if (discovery) index(discovery);
    if (repository?.value && repository.lastSuccessAt) {
      const { repoId, canonicalRepositoryUrl, stars, archived, repositoryPushedAt, license } = repository.value;
      index({ repoId, canonicalRepositoryUrl, stars, archived, repositoryPushedAt, license, observedAt: repository.lastSuccessAt });
    }
  }

  return {
    get(identity: Pick<Identity, "repoId" | "repositoryUrl">) {
      if (identity.repoId !== null) return byId.get(identity.repoId) ?? null;
      const matched = byUrl.get(identity.repositoryUrl?.toLowerCase() ?? "");
      return matched ? byId.get(matched.repoId) ?? matched : null;
    },
    save(metrics: CandidateRepositoryMetrics, alias?: string) {
      if (snapshot) {
        const entry = snapshot.repositories[String(metrics.repoId)] ??= {};
        if (!entry.discovery || Date.parse(entry.discovery.observedAt) <= Date.parse(metrics.observedAt)) entry.discovery = metrics;
      }
      index(metrics);
      if (alias) index(metrics, alias);
    },
  };
}
