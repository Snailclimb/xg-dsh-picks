import { z } from "zod";
import { candidateMetricsIndex, readCandidateMetrics } from "../data/candidate-metrics";
import { deferred, errorCode, SourceError, type HttpClient } from "../data/http";
import { repoSlug, type Identity, type Observations } from "../data/schema";
import { githubUrl } from "../data/sources";
import type { Report } from "../data/report";

const repositoryIdentity = z.object({ id: z.number().int().positive(), html_url: z.string().refine(value => repoSlug(value) !== null) });
const interval = 7 * 24 * 60 * 60 * 1000;

/** Refresh missing and stale candidate metrics without changing candidate or review data. */
export async function collectCandidateMetrics(snapshot: Observations, identities: readonly Identity[], client: HttpClient, report: Report, now = new Date()) {
  const metrics = candidateMetricsIndex(snapshot);
  const unique = new Map<string, Identity>();
  for (const identity of identities) {
    const slug = identity.repositoryUrl && repoSlug(identity.repositoryUrl);
    if (!slug) continue;
    const key = identity.repoId === null ? `url:${slug.toLowerCase()}` : `id:${identity.repoId}`;
    if (!unique.has(key)) unique.set(key, identity);
  }
  const due = [...unique.values()].map(identity => ({ identity, previous: metrics.get(identity) }))
    .filter(({ previous }) => !previous || now.getTime() - Date.parse(previous.observedAt) >= interval)
    .sort((a, b) => (a.previous ? Date.parse(a.previous.observedAt) : 0) - (b.previous ? Date.parse(b.previous.observedAt) : 0));
  let succeeded = 0;
  for (const { identity } of due) {
    // A prior request may have filled a second alias of the same repository.
    const current = metrics.get(identity);
    if (current && now.getTime() - Date.parse(current.observedAt) < interval) continue;
    const slug = repoSlug(identity.repositoryUrl!)!;
    const target = identity.repositoryUrl!;
    try {
      const url = identity.repoId === null ? githubUrl("repos", ...slug.split("/")) : githubUrl("repositories", identity.repoId);
      const response = await client.json(url);
      const parsed = repositoryIdentity.parse(response.data);
      if (identity.repoId !== null && identity.repoId !== parsed.id) throw new SourceError("REPOSITORY_ID_MISMATCH");
      const sample = readCandidateMetrics(response.data, { repoId: parsed.id, repositoryUrl: parsed.html_url }, now.toISOString());
      if (!sample) throw new SourceError("REPOSITORY_METRICS_MISSING");
      metrics.save(sample, target);
      succeeded++;
      report.rows.push({ operation: "candidate-metrics", source: "github", target, status: "ok" });
    } catch (error) {
      const code = errorCode(error);
      report.rows.push({ operation: "candidate-metrics", source: "github", target, status: deferred(code) ? "deferred" : "failed", errorCode: code, retained: !!current });
      if (deferred(code)) break;
    }
  }
  return { due: due.length, succeeded };
}
