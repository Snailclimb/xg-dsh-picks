import { createHash } from "node:crypto";
import { z } from "zod";
import { candidate, count, instant, npmName, repoId, repoSlug, repoUrl, submission, type Candidate, type Config, type Identity, type Observations, type Review } from "./schema";
import { errorCode, deferred, SourceError, type HttpClient } from "./http";
import { Report } from "./report";
import { githubUrl, npmUrl, parseNpmRepository } from "./sources";
import { candidateMetricsIndex, readCandidateMetrics } from "./candidate-metrics";

const candidateInput = candidate.omit({ candidateId: true, reviewStatus: true });
const progress = z.strictObject({
  cursor: count, lastCompletedAt: instant.nullable(), pending: candidateInput.optional(),
});
const queueSchema = z.strictObject({
  schemaVersion: z.literal(1), items: z.array(candidate), queries: z.record(z.string(), progress),
});
export type Queue = z.infer<typeof queueSchema>;

export function checkQueue(input: unknown) {
  const queue = queueSchema.parse(input);
  if (new Set(queue.items.map(({ candidateId }) => candidateId)).size !== queue.items.length) throw new Error("重复候选 ID");
  return queue;
}

type CandidateInput = Omit<Candidate, "candidateId" | "reviewStatus">;
function sameIdentity(a: Identity, b: Identity) {
  if (a.subpath !== b.subpath) return false;
  if (a.repoId !== null && b.repoId !== null) return a.repoId === b.repoId;
  return !!a.repositoryUrl && a.repositoryUrl.toLowerCase() === b.repositoryUrl?.toLowerCase();
}

export function addCandidate(queue: Queue, reviews: Review[], incoming: CandidateInput, canAdd = true) {
  const { identity, npmPackages } = incoming;
  const queued = queue.items.find((row) => sameIdentity(row.identity, identity));
  // A monorepo's initial search result and approved child may have different paths.
  const alreadyReviewed = queued && reviews.some((review) => review.candidateId === queued.candidateId &&
    (review.status === "approved" || review.status === "rejected"));
  if (alreadyReviewed) return false;
  const relevant = reviews.filter((row) => sameIdentity(identity, row.identity) ||
    (!identity.repositoryUrl && row.identity.repositoryUrl === null && row.npmPackage !== null && npmPackages.includes(row.npmPackage)));
  if (relevant.some(({ status }) => status === "rejected" || status === "approved")) return false;
  const decision = relevant[0];
  const existing = queue.items.find((row) => row.candidateId === decision?.candidateId || row === queued ||
    ((!row.identity.repositoryUrl || !identity.repositoryUrl) &&
      row.npmPackages.some((pkg) => npmPackages.includes(pkg))));
  if (!existing && !canAdd) return null;

  if (existing) {
    if (identity.repoId !== null || (!existing.identity.repositoryUrl && identity.repositoryUrl)) existing.identity = identity;
    existing.npmPackages = [...new Set([...existing.npmPackages, ...npmPackages])];
    existing.topics = [...new Set([...existing.topics, ...incoming.topics])].slice(0, 100);
    if (!existing.summary) existing.summary = incoming.summary;
    for (const origin of incoming.origins) {
      if (!existing.origins.some((row) => row.source === origin.source && row.query === origin.query &&
        row.sourceUrl === origin.sourceUrl && row.npmPackage === origin.npmPackage)) existing.origins.push(origin);
    }
    return false;
  }

  const stableKey = (identity.repositoryUrl?.toLowerCase() || "npm:" + npmPackages[0]) + ":" + identity.subpath;
  const candidateId = decision?.candidateId ?? "candidate-" + createHash("sha256").update(stableKey).digest("hex").slice(0, 24);
  // Same URL with a different numeric identity needs a distinct candidate and a fresh review.
  const id = queue.items.some((row) => row.candidateId === candidateId) ? candidateId + "-" + identity.repoId : candidateId;
  queue.items.push(candidate.parse({ candidateId: id, ...incoming }));
  return true;
}

export function importSubmission(queue: Queue, reviews: Review[], input: unknown, now = new Date().toISOString()) {
  const parsed = submission.parse(input);
  const { repositoryUrl, subpath, npmPackage, summary, evidence } = parsed;
  return addCandidate(queue, reviews, {
    identity: { repositoryUrl, repoId: null, subpath },
    npmPackages: npmPackage ? [npmPackage] : [],
    summary: [summary, evidence && "提交证据：" + evidence].filter(Boolean).join("\n").slice(0, 3000), topics: [],
    origins: [{ source: "submission", sourceUrl: repositoryUrl, query: null, discoveredAt: now, npmPackage }],
  });
}

const githubPage = z.object({
  total_count: count, incomplete_results: z.boolean(),
  items: z.array(z.looseObject({
    id: repoId, html_url: repoUrl, description: z.string().nullable(), topics: z.array(z.string()).default([]),
  })),
});
const npmPage = z.object({
  total: count,
  objects: z.array(z.object({ package: z.object({
    name: npmName, description: z.string().optional(), keywords: z.array(z.string()).optional(),
    links: z.object({ repository: z.string().optional() }).optional(),
  }) })),
});

const week = 7 * 24 * 3600000;
type Provider = "github" | "npm";

function searchUrl(provider: Provider, query: string, offset: number, size: number) {
  const url = provider === "github"
    ? githubUrl("search", "repositories") : new URL("https://registry.npmjs.org/-/v1/search");
  if (provider === "github") {
    url.searchParams.set("q", query);
    url.searchParams.set("per_page", String(size));
    url.searchParams.set("sort", "updated");
    url.searchParams.set("order", "desc");
    url.searchParams.set("page", String(Math.floor(offset / size) + 1));
  } else {
    url.searchParams.set("text", query);
    url.searchParams.set("size", String(size));
    url.searchParams.set("from", String(offset));
  }
  return url;
}

async function readPage(provider: Provider, client: HttpClient, url: URL, query: string, now: string, metrics: ReturnType<typeof candidateMetricsIndex>) {
  const response = await client.json(url);
  if (response.status === 304) throw new SourceError("CACHE_MISS_304");
  if (provider === "github") {
    const data = githubPage.parse(response.data);
    return {
      total: data.total_count, incomplete: data.incomplete_results,
      items: data.items.map((item): CandidateInput => {
        const sample = readCandidateMetrics(item, { repoId: item.id, repositoryUrl: item.html_url }, now);
        if (sample) metrics.save(sample);
        return {
          identity: { repositoryUrl: item.html_url, repoId: item.id, subpath: "" },
          npmPackages: [], summary: (item.description ?? "").slice(0, 3000), topics: item.topics.slice(0, 100),
          origins: [{ source: "github", sourceUrl: url.href, query, discoveredAt: now, npmPackage: null }],
        };
      }),
    };
  }
  const data = npmPage.parse(response.data);
  return {
    total: data.total, incomplete: false,
    items: data.objects.map(({ package: pkg }): CandidateInput => {
      // Search results do not provide repository.directory. Keep these separate until the path is known.
      return {
        identity: { repositoryUrl: null, repoId: null, subpath: "" },
        npmPackages: [pkg.name], summary: (pkg.description ?? "").slice(0, 3000), topics: pkg.keywords?.slice(0, 100) ?? [],
        origins: [{ source: "npm", sourceUrl: url.href, query, discoveredAt: now, npmPackage: pkg.name }],
      };
    }),
  };
}

const locationResponse = z.object({
  "dist-tags": z.object({ latest: z.string() }),
  versions: z.record(z.string(), z.unknown()),
});

async function enrichNpm(candidate: CandidateInput, client: HttpClient, report: Report) {
  const pkg = candidate.npmPackages[0];
  const url = npmUrl(pkg);
  try {
    const response = await client.json(url, {}, 4 * 1024 * 1024);
    if (response.status === 304) throw new SourceError("CACHE_MISS_304");
    const data = locationResponse.parse(response.data);
    const version = z.object({ name: npmName, repository: z.unknown().optional() }).parse(data.versions[data["dist-tags"].latest]);
    if (version.name !== pkg) throw new SourceError("NPM_MAPPING_CONFLICT");
    const identity = parseNpmRepository(version.repository);
    if (identity) candidate.identity = { repositoryUrl: identity.repositoryUrl, subpath: identity.directory, repoId: null };
    if (identity) report.rows.push({ operation: "candidate-location", source: "npm", target: pkg, status: "ok" });
    else report.skip("candidate-location", "npm", pkg, "REPOSITORY_UNVERIFIED");
  } catch (error) {
    const code = errorCode(error);
    report.rows.push({ operation: "candidate-location", source: "npm", target: pkg, status: deferred(code) ? "deferred" : "failed", errorCode: code });
    // Do not advance past an item whose location could not be fetched temporarily.
    if (code !== "HTTP_404") throw error;
  }
}

const repositoryIdentity = z.object({ id: repoId, html_url: repoUrl });

export async function discover(queue: Queue, reviews: Review[], snapshot: Observations, client: HttpClient, config: Config, report: Report, onlyDue: boolean, now = new Date(), onScreened?: (item: CandidateInput) => void) {
  let newCount = 0;
  const sources: [Provider, string[]][] = [["github", config.githubQueries], ["npm", config.npmQueries]];
  const completedAt = now.toISOString();
  const metrics = candidateMetricsIndex(snapshot);
  const repositoryFailures = new Map<number | string, unknown>();
  const npmLocations = new Map<string, Identity>();
  for (const row of queue.items) {
    if (row.npmPackages.length === 1 && row.identity.repositoryUrl) npmLocations.set(row.npmPackages[0], row.identity);
  }

  async function screen(provider: Provider, item: CandidateInput) {
    if (provider === "npm" && !item.identity.repositoryUrl) {
      const pkg = item.npmPackages[0];
      const known = npmLocations.get(pkg);
      if (known) item.identity = known;
      else {
        await enrichNpm(item, client, report);
        npmLocations.set(pkg, item.identity);
      }
    }
    const identity = item.identity;
    if (!identity.repositoryUrl) return "REPOSITORY_UNVERIFIED";
    let sample = metrics.get(identity);
    const age = sample ? now.getTime() - Date.parse(sample.observedAt) : Infinity;
    if (!sample || age >= week) {
      const key = identity.repoId ?? identity.repositoryUrl.toLowerCase();
      if (repositoryFailures.has(key)) throw repositoryFailures.get(key);
      try {
        const url = identity.repoId === null
          ? githubUrl("repos", ...repoSlug(identity.repositoryUrl)!.split("/"))
          : githubUrl("repositories", identity.repoId);
        const response = await client.json(url);
        if (response.status === 304) throw new SourceError("CACHE_MISS_304");
        const { id, html_url } = repositoryIdentity.parse(response.data);
        if (identity.repoId !== null && identity.repoId !== id) throw new SourceError("REPOSITORY_ID_MISMATCH");
        sample = readCandidateMetrics(response.data, { repoId: id, repositoryUrl: html_url }, completedAt);
        if (!sample) throw new SourceError("REPOSITORY_METRICS_MISSING");
        metrics.save(sample, identity.repositoryUrl);
      } catch (error) {
        repositoryFailures.set(key, error);
        throw error;
      }
    }
    item.identity = { ...identity, repoId: sample.repoId, repositoryUrl: sample.canonicalRepositoryUrl };
    if (provider === "npm") npmLocations.set(item.npmPackages[0], item.identity);
    if (sample.archived) return "REPOSITORY_ARCHIVED";
    if (sample.stars < config.minRepositoryStars) return "BELOW_REPOSITORY_STAR_THRESHOLD";
    return null;
  }
  // One page per query in each pass keeps common queries from consuming the whole run.
  const work = sources.flatMap(([provider, queries]) => queries.map((query) => {
    const id = provider + ":" + query;
    const state = queue.queries[id] ??= { cursor: 0, lastCompletedAt: null };
    const waiting = onlyDue && !state.pending && state.cursor === 0 && state.lastCompletedAt &&
      now.getTime() - Date.parse(state.lastCompletedAt) < week;
    return { provider, query, state, stopped: !!waiting };
  }));
  for (const item of work) {
    if (item.stopped) report.skip("search", item.provider, item.query, "NOT_DUE");
  }
  for (let pass = 0; pass < config.pagesPerQuery; pass++) {
    for (const entry of work) {
      if (entry.stopped) continue;
      const { provider, query, state } = entry;
      const offset = state.cursor;
      const page = Math.floor(offset / config.pageSize) + 1;
      const detail: Report["discovery"][number] = {
        source: provider, query, page, cursor: offset, returned: 0, added: 0, repeated: 0,
        total: null, incomplete: false, truncated: true, skipped: {},
      };
      report.discovery.push(detail);
      if (newCount >= config.newCandidates) {
        detail.reason = "CANDIDATE_BUDGET";
        report.skip("search", provider, query, detail.reason, true);
        entry.stopped = true;
        continue;
      }
      try {
        const url = searchUrl(provider, query, offset, config.pageSize);
        const result = await readPage(provider, client, url, query, completedAt, metrics);
        detail.total = result.total;
        detail.returned = result.items.length;
        detail.incomplete = result.incomplete;
        const ceiling = provider === "github" ? Math.min(result.total, 1000) : result.total;
        // GitHub returns the whole numbered page. npm starts at the requested absolute offset.
        const inPageOffset = provider === "github" ? offset % config.pageSize : 0;
        const items = result.items.slice(inPageOffset, inPageOffset + Math.max(0, ceiling - offset));
        async function processItem(item: CandidateInput) {
          const target = provider === "npm" ? item.npmPackages[0] : item.identity.repositoryUrl!;
          let reason: Awaited<ReturnType<typeof screen>>;
          try {
            reason = await screen(provider, item);
          } catch (error) {
            state.pending = candidateInput.parse(item);
            report.skip("candidate-screen", provider, target, errorCode(error), true);
            throw error;
          }
          delete state.pending;
          if (reason) {
            detail.skipped[reason] = (detail.skipped[reason] ?? 0) + 1;
            report.skip("candidate-screen", provider, target, reason);
            return;
          }
          onScreened?.(item);
          const added = addCandidate(queue, reviews, item);
          if (added) { newCount++; detail.added++; }
          else detail.repeated++;
        }
        let processed = 0;
        if (state.pending) {
          const pending = state.pending;
          const first = items[0];
          const sameHit = first && (provider === "github" ? sameIdentity(first.identity, pending.identity)
            : first.npmPackages[0] === pending.npmPackages[0]);
          // Search results can move between runs. Retry the saved hit even
          // if it disappeared, and only count it if it still occupies this slot.
          await processItem(pending);
          if (sameHit) state.cursor = offset + ++processed;
        }
        while (processed < items.length && newCount < config.newCandidates) {
          await processItem(items[processed]);
          state.cursor = offset + ++processed;
        }
        const next = offset + processed;
        const reachedEnd = (next >= ceiling || result.items.length < config.pageSize) && processed === items.length;
        if (reachedEnd) {
          state.cursor = 0;
          if (!result.incomplete) state.lastCompletedAt = completedAt;
          detail.truncated = result.incomplete || result.total > ceiling;
          detail.reason = result.incomplete ? "UPSTREAM_INCOMPLETE" : detail.truncated ? "UPSTREAM_CAP" : undefined;
          entry.stopped = true;
        } else {
          state.cursor = next;
          detail.reason = newCount >= config.newCandidates ? "CANDIDATE_BUDGET" : "PAGE_WINDOW";
          if (newCount >= config.newCandidates) entry.stopped = true;
        }
        detail.cursor = state.cursor;
        report.rows.push({ operation: "search", source: provider, target: query, status: "ok" });
      } catch (error) {
        const code = errorCode(error);
        detail.reason = code;
        detail.cursor = state.cursor;
        report.rows.push({ operation: "search", source: provider, target: query, status: deferred(code) ? "deferred" : "failed", errorCode: code });
        entry.stopped = true;
      }
    }
  }
  return queue;
}
