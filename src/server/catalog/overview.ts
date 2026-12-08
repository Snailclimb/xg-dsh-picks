import { desc, inArray } from "drizzle-orm";
import { readPreviewStatus } from "../admin/workbench";
import { readRepositorySchedule } from "../repository-sync/runs";
import { catalogDatabase } from "./db";
import {
  catalogCandidate,
  catalogObservation,
  catalogPluginRevision,
  catalogReview,
} from "./schema";
import { activeBaseline, baselineEditorial } from "./store";

function snapshotSummary(snapshot: { repositories?: Record<string, unknown>; plugins?: Record<string, unknown> } | null, capturedAt: string | null) {
  if (!snapshot) return null;
  const repositories = snapshot.repositories ?? {};
  const plugins = snapshot.plugins ?? {};
  let repositorySources = 0, repositoryErrors = 0, pluginSources = 0, pluginErrors = 0;
  for (const value of Object.values(repositories)) {
    const row = value as Record<string, unknown>;
    for (const source of [row.repository, row.head, row.release, ...Object.values((row.branchHeads ?? {}) as Record<string, unknown>)]) {
      if (!source || typeof source !== "object") continue;
      repositorySources++;
      if ((source as { status?: string }).status === "error") repositoryErrors++;
    }
  }
  for (const value of Object.values(plugins)) {
    const row = value as Record<string, unknown>;
    for (const source of [row.npm, row.downloads, ...Object.values((row.files ?? {}) as Record<string, unknown>)]) {
      if (!source || typeof source !== "object") continue;
      pluginSources++;
      if ((source as { status?: string }).status === "error") pluginErrors++;
    }
  }
  return {
    repositories: Object.keys(repositories).length,
    repositorySources,
    repositoryErrors,
    plugins: Object.keys(plugins).length,
    pluginSources,
    pluginErrors,
    fileSources: pluginSources,
    fileErrors: 0,
    npmSources: 0,
    npmErrors: 0,
    fetchedAt: capturedAt ?? "",
  };
}

/** Authoritative workbench data for stage 2. Same response shape as file mode. */
export async function readCatalogOverview() {
  const db = catalogDatabase();
  const [baseline, counts, observations, revisions, repositoryTask] = await Promise.all([
    activeBaseline(),
    db.select({ status: catalogCandidate.status }).from(catalogCandidate).then((rows) => ({
      total: rows.length,
      pending: rows.filter(({ status }) => status === "pending").length,
      approved: rows.filter(({ status }) => status === "approved").length,
      "needs-info": rows.filter(({ status }) => status === "needs-info").length,
      rejected: rows.filter(({ status }) => status === "rejected").length,
    })),
    db.select().from(catalogObservation).orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1).then((rows) => rows[0] ?? null),
    db.select({ id: catalogPluginRevision.id, state: catalogPluginRevision.state }).from(catalogPluginRevision)
      .where(inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"])),
    readRepositorySchedule(),
  ]);
  const editorial = baselineEditorial(baseline?.pkg);
  const published = editorial.filter(({ publicationStatus }) => publicationStatus === "published").length;
  const unpublished = editorial.filter(({ publicationStatus }) => publicationStatus === "unpublished").length;
  const reviews = await db.select({ id: catalogReview.id }).from(catalogReview);
  const preview = await readPreviewStatus().catch(() => ({
    state: "unconfigured" as const, managed: null, origin: null, version: null, detail: "预览状态不可读。",
  }));
  return {
    generatedAt: new Date().toISOString(),
    plugins: {
      state: editorial.length ? "ready" as const : "empty" as const,
      total: editorial.length,
      published,
      draft: revisions.length,
      unpublished,
      items: [],
    },
    candidates: {
      state: counts.total ? "ready" as const : "empty" as const,
      pending: counts.pending,
      total: counts.total,
      decisions: {
        approved: counts.approved,
        rejected: counts.rejected,
        "needs-info": counts["needs-info"],
        pending: counts.pending,
      },
      reviews: reviews.length,
      items: [],
      note: counts.total ? "" : "数据库候选为空。",
    },
    collection: {
      snapshot: snapshotSummary(observations?.snapshot ?? null, observations?.capturedAt.toISOString() ?? null),
      runs: [],
      state: observations || (repositoryTask.availability === "ready" && repositoryTask.latest) ? "ready" as const : "empty" as const,
    },
    repositoryTask,
    preview,
  };
}
