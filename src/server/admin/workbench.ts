import { readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { candidateMetricsIndex } from "../../../scripts/data/candidate-metrics";
import { observationsSchema, type CandidateRepositoryMetrics } from "../../../scripts/data/schema";
import { catalogMode } from "../catalog/config";

const maxJsonBytes = 32 * 1024 * 1024;
const projectRoot = process.cwd();

async function readJson(relative: string): Promise<unknown | null> {
  try {
    const path = isAbsolute(relative) ? relative : join(/* turbopackIgnore: true */ projectRoot, relative);
    if ((await stat(path)).size > maxJsonBytes) return null;
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown, max = 200) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function day(value: unknown) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
}

function countValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export type PluginRow = {
  summary: string;
  tags: string[];
  id: string;
  name: string;
  author: string;
  category: string;
  publicationStatus: string;
  verification: string;
  sourceCheckedAt: string;
};

export async function readPlugins() {
  const data = await readJson("content/plugins/editorial.json");
  if (!Array.isArray(data)) {
    return { state: "empty" as const, total: 0, published: 0, draft: 0, unpublished: 0, items: [] as PluginRow[] };
  }
  const items: PluginRow[] = [];
  let published = 0, draft = 0, unpublished = 0;
  for (const value of data) {
    const row = record(value);
    if (!row || typeof row.id !== "string" || typeof row.name !== "string") continue;
    const status = text(row.publicationStatus, 20) || "unknown";
    if (status === "published") published++;
    else if (status === "draft") draft++;
    else if (status === "unpublished") unpublished++;
    items.push({
      id: row.id.slice(0, 120),
      name: row.name.slice(0, 200),
      author: text(row.author, 120),
      summary: text(row.summary, 1000),
      tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === "string") : [],
      category: text(row.category, 40),
      publicationStatus: status,
      verification: text(row.verification, 40),
      sourceCheckedAt: day(row.sourceCheckedAt),
    });
  }
  return { state: "ready" as const, total: items.length, published, draft, unpublished, items };
}

export type CandidateRow = {
  candidateId: string;
  repository: string;
  subpath: string;
  summary: string;
  sources: string[];
  reviewStatus: string;
  reviewedAt: string;
  pluginId: string;
  note: string;
  repositoryMetrics: CandidateRepositoryMetrics | null;
};

export async function readCandidates({ includeMetrics = false } = {}) {
  const [rawQueue, reviews, snapshot] = await Promise.all([
    readJson("data/candidates/queue.json"),
    readJson("data/candidates/reviews.json"),
    includeMetrics ? readJson("data/observations/snapshot.json") : null,
  ]);
  const queue = record(rawQueue);
  const metrics = candidateMetricsIndex(includeMetrics ? observationsSchema.safeParse(snapshot).data : null);
  const decisions = { approved: 0, rejected: 0, "needs-info": 0, pending: 0 };
  const byCandidate = new Map<string, { status: string; reviewedAt: string; pluginId: string; reason: string }>();
  if (Array.isArray(reviews)) {
    for (const value of reviews) {
      const row = record(value);
      if (!row || typeof row.candidateId !== "string" || typeof row.status !== "string") continue;
      if (row.status === "approved") decisions.approved++;
      else if (row.status === "rejected") decisions.rejected++;
      else if (row.status === "needs-info") decisions["needs-info"]++;
      else if (row.status === "pending") decisions.pending++;
      byCandidate.set(row.candidateId, {
        status: row.status,
        reviewedAt: day(row.reviewedAt),
        pluginId: text(row.pluginId, 120),
        reason: text(row.reason, 500),
      });
    }
  }

  const items: CandidateRow[] = [];
  const queueItems = queue && Array.isArray(queue.items) ? queue.items : null;
  if (queueItems) {
    for (const value of queueItems) {
      const row = record(value);
      const identity = record(row?.identity);
      if (!row || typeof row.candidateId !== "string" || !identity) continue;
      const review = byCandidate.get(row.candidateId);
      items.push({
        candidateId: row.candidateId.slice(0, 120),
        repository: text(identity.repositoryUrl, 300),
        subpath: text(identity.subpath, 300),
        repositoryMetrics: metrics.get({
          repoId: typeof identity.repoId === "number" ? identity.repoId : null,
          repositoryUrl: typeof identity.repositoryUrl === "string" ? identity.repositoryUrl : null,
        }),
        summary: text(row.summary, 500),
        sources: Array.isArray(row.origins)
          ? row.origins.map(origin => text(record(origin)?.source, 20)).filter(Boolean).slice(0, 6)
          : [],
        reviewStatus: review?.status ?? "pending",
        reviewedAt: review?.reviewedAt ?? "",
        pluginId: review?.pluginId ?? "",
        note: review?.reason ?? "",
      });
    }
  }

  return {
    state: queueItems && items.length > 0 ? "ready" as const : "empty" as const,
    pending: items.filter(row => row.reviewStatus === "pending").length,
    total: items.length,
    decisions,
    reviews: byCandidate.size,
    items,
    note: queueItems
      ? items.length === 0 ? "候选队列为空。" : ""
      : "候选队列尚未生成；审核历史仍可查看。",
  };
}

export type RunRow = {
  name: string;
  collection: string;
  build: string;
  requests: number;
  reviewItems: number;
  startedAt: string;
  finishedAt: string;
  publishedVersion: string;
  reason: string;
};

function sourceState(value: unknown) {
  const row = record(value);
  if (!row || typeof row.status !== "string") return null;
  return { status: row.status, fetchedAt: text(row.fetchedAt, 40), lastSuccessAt: text(row.lastSuccessAt, 40) };
}

function summarizeSources(values: unknown[], target: { states: number; errors: number; latest: string }) {
  for (const value of values) {
    const state = sourceState(value);
    if (!state) continue;
    target.states++;
    if (state.status === "error") target.errors++;
    if (state.fetchedAt > target.latest) target.latest = state.fetchedAt;
  }
}

export async function readCollection() {
  const snapshot = record(await readJson("data/observations/snapshot.json"));
  let snapshotSummary: {
    repositories: number;
    repositorySources: number;
    repositoryErrors: number;
    plugins: number;
    pluginSources: number;
    pluginErrors: number;
    fileSources: number;
    fileErrors: number;
    npmSources: number;
    npmErrors: number;
    fetchedAt: string;
  } | null = null;
  if (snapshot) {
    const repositories = record(snapshot.repositories) ?? {};
    const plugins = record(snapshot.plugins) ?? {};
    const repository = { states: 0, errors: 0, latest: "" };
    const plugin = { states: 0, errors: 0, latest: "" };
    const files = { states: 0, errors: 0, latest: "" };
    const npm = { states: 0, errors: 0, latest: "" };
    for (const value of Object.values(repositories)) {
      const row = record(value) ?? {};
      summarizeSources([row.repository, row.head, row.release], repository);
      const branchHeads = record(row.branchHeads) ?? {};
      summarizeSources(Object.values(branchHeads), repository);
    }
    for (const value of Object.values(plugins)) {
      const row = record(value) ?? {};
      const pluginFiles = record(row.files) ?? {};
      summarizeSources(Object.values(pluginFiles), files);
      summarizeSources([row.npm], npm);
      summarizeSources([row.downloads], npm);
      plugin.states += Object.keys(pluginFiles).length;
      if (sourceState(row.npm)) plugin.states++;
      if (sourceState(row.downloads)) plugin.states++;
    }
    const latest = [repository.latest, plugin.latest, files.latest, npm.latest].sort().at(-1) ?? "";
    snapshotSummary = {
      repositories: Object.keys(repositories).length,
      repositorySources: repository.states,
      repositoryErrors: repository.errors,
      plugins: Object.keys(plugins).length,
      pluginSources: plugin.states,
      pluginErrors: files.errors + npm.errors,
      fileSources: files.states,
      fileErrors: files.errors,
      npmSources: npm.states,
      npmErrors: npm.errors,
      fetchedAt: latest,
    };
  }

  const runs: RunRow[] = [];
  try {
    const directory = join(projectRoot, "reports", "data", "scheduled");
    const filenames = (await readdir(directory)).filter(name => /^run-[a-z0-9-]+\.json$/i.test(name)).sort().reverse().slice(0, 10);
    for (const name of filenames) {
      const row = record(await readJson(join("reports", "data", "scheduled", name)));
      if (!row) continue;
      const outcomes = record(row.outcomes) ?? {};
      let failed = 0, deferred = 0;
      for (const value of Object.values(outcomes)) {
        const counts = record(value);
        failed += countValue(counts?.failed);
        deferred += countValue(counts?.deferred);
      }
      const legacyCompleted = row.completed === true;
      runs.push({
        name,
        collection: text(row.collection, 20) || (legacyCompleted ? "changed" : "failed"),
        build: text(row.build, 20) || (legacyCompleted ? "published" : "skipped"),
        requests: countValue(row.requests ?? row.totalRequests),
        reviewItems: countValue(row.reviewItems),
        startedAt: text(row.startedAt, 40),
        finishedAt: text(row.finishedAt, 40),
        publishedVersion: text(row.publishedVersion, 80),
        reason: text(row.reason, 120) || (failed || deferred ? `FAILED_${failed}_DEFERRED_${deferred}` : ""),
      });
    }
  } catch {
    // Missing reports are a normal empty state on a fresh checkout.
  }

  return {
    snapshot: snapshotSummary,
    runs,
    state: snapshotSummary || runs.length > 0 ? "ready" as const : "empty" as const,
  };
}

function previewOrigin() {
  const fallback = catalogMode() === "db" ? "http://127.0.0.1:3224" : "http://127.0.0.1:3213";
  const raw = process.env.ADMIN_PREVIEW_ORIGIN?.trim() || fallback;
  try {
    const url = new URL(raw);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function readPreviewStatus() {
  let managed: { pid: number; started: string; publishedAt: string; version: string; previousVersion: string } | null = null;
  const state = record(await readJson(join(".cache", "data", "preview", "state.json")));
  if (state) {
    const active = record(state.active);
    const previous = record(state.previous);
    if (active) {
      managed = {
        pid: countValue(active.pid),
        started: text(active.started, 80),
        publishedAt: text(state.publishedAt, 80),
        version: text(active.version, 80),
        previousVersion: text(previous?.version, 80),
      };
    }
  }

  // Stage 2 CLI keeps its managed state in a separate, explicit state root.
  if (catalogMode() === "db") {
    const root = process.env.CATALOG_STATE_ROOT?.trim() || join(projectRoot, ".cache", "catalog", "stage2");
    const stage = record(await readJson(join(root, "state.json")));
    const active = record(stage?.active);
    const previous = record(stage?.previous);
    if (active) {
      managed = {
        pid: countValue(active.pid),
        started: text(active.started, 80),
        publishedAt: text(stage?.updatedAt, 80),
        version: text(active.fingerprint, 80),
        previousVersion: text(previous?.fingerprint, 80),
      };
    }
  }

  const origin = previewOrigin();
  if (!origin) return { state: "unconfigured" as const, managed, origin: null, version: null, detail: "预览地址配置无效。" };
  try {
    const response = await fetch(new URL("/api/preview-version", origin), {
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(1500),
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error("not ok");
    // A redirect is never accepted: the fingerprint must come from the
    // configured loopback origin itself, not a followed cross-origin target.
    if (new URL(response.url).origin !== origin) throw new Error("origin changed");
    const body = await response.json().catch(() => null) as { version?: unknown } | null;
    if (typeof body?.version !== "string" || !/^[a-f0-9]{64}$/.test(body.version)) throw new Error("no fingerprint");
    return {
      state: "reachable" as const,
      managed,
      origin,
      version: body.version,
      detail: "",
    };
  } catch {
    const port = new URL(origin).port || "默认端口";
    return {
      state: "unreachable" as const,
      managed,
      origin,
      version: null,
      detail: `预览端口 ${port} 尚未返回有效的数据指纹；如果预览未启动，这属于正常空态。`,
    };
  }
}

export async function readWorkbench() {
  const [plugins, candidates, collection, preview] = await Promise.all([
    readPlugins(),
    readCandidates(),
    readCollection(),
    readPreviewStatus(),
  ]);
  return { generatedAt: new Date().toISOString(), plugins, candidates, collection, preview };
}
