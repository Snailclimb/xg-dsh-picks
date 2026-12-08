import { isCategoryId, resolveCategory } from "../../data/category-ids";
import { githubRepositoryOwner } from "../../data/plugin-icons";
import { registryFromPackage } from "./category-validation";
import { and, asc, desc, eq, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { Editorial, Identity } from "../../../scripts/data/schema";
import { editorialRecord } from "../../../scripts/data/schema";
import { candidateMetricsIndex } from "../../../scripts/data/candidate-metrics";
import { AdminError } from "../admin/http";
import { catalogDatabase } from "./db";
import type { CatalogTransaction, CatalogWriter } from "./db";
import {
  catalogCandidate,
  catalogCategoryRevision,
  catalogGroupRevision,
  catalogLogoAsset,
  catalogObservation,
  catalogPlugin,
  catalogPluginRevision,
  catalogRelease,
  catalogReleaseState,
  catalogReview,
  type CandidateStatus,
  type ReleaseInputPackage,
  type RevisionState,
} from "./schema";

export type Page<T> = { items: T[]; nextCursor: string | null };

function encodeCursor(value: unknown[]) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function decodeCursor(value: string | null | undefined): unknown[] | null {
  if (!value || value.length > 300) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function dateCursor(value: string | null | undefined) {
  const parsed = decodeCursor(value);
  if (!parsed || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return null;
  const date = new Date(parsed[0]);
  return Number.isFinite(date.getTime()) ? { date, id: parsed[1] } : null;
}

export function pageCursor(date: Date, id: string) {
  return encodeCursor([date.toISOString(), id]);
}

export const candidateStatuses: CandidateStatus[] = ["pending", "approved", "needs-info", "rejected"];

export async function listCandidates(input: {
  q?: string;
  status?: CandidateStatus | null;
  limit?: number;
  cursor?: string | null;
  includeCandidateAvatars?: boolean;
}) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const cursor = dateCursor(input.cursor);
  if (input.cursor && !cursor) throw new AdminError(422, "INVALID_CURSOR");
  const conditions: SQL[] = [];
  if (input.status) conditions.push(eq(catalogCandidate.status, input.status));
  if (input.q) {
    const needle = "%" + input.q.slice(0, 80).replace(/[\\%_]/g, (char) => "\\" + char) + "%";
    conditions.push(or(
      ilike(catalogCandidate.candidateId, needle),
      ilike(catalogCandidate.summary, needle),
      ilike(catalogCandidate.pluginId, needle),
      sql`${catalogCandidate.identity}->>'repositoryUrl' ilike ${needle}`,
    )!);
  }
  if (cursor) {
    conditions.push(or(
      lt(catalogCandidate.updatedAt, cursor.date),
      and(eq(catalogCandidate.updatedAt, cursor.date), lt(catalogCandidate.candidateId, cursor.id)),
    )!);
  }
  const where = conditions.length ? and(...conditions) : undefined;
  const rows = await catalogDatabase().select().from(catalogCandidate)
    .where(where).orderBy(desc(catalogCandidate.updatedAt), desc(catalogCandidate.candidateId)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const [latest, observation] = await Promise.all([
    latestReviews(page.map(({ candidateId }) => candidateId)),
    page.length ? latestObservation() : null,
  ]);
  const metrics = candidateMetricsIndex(observation?.snapshot);
  return {
    items: page.map((row) => ({
      ...summarizeCandidate(row),
      repositoryMetrics: metrics.get(row.identity),
      ...(input.includeCandidateAvatars ? { avatarSrc: (() => {
        const owner = githubRepositoryOwner(row.identity.repositoryUrl ?? undefined)?.toLowerCase();
        const avatar = owner && observation?.snapshot.candidateAvatars?.[owner];
        return avatar ? `data:image/webp;base64,${avatar.bytesBase64}` : undefined;
      })() } : {}),
      latest: latest.get(row.candidateId) ?? null,
    })),
    nextCursor: rows.length > limit && last ? pageCursor(last.updatedAt, last.candidateId) : null,
  };
}

export type ReviewSummary = {
  version: number;
  status: CandidateStatus;
  reason: string;
  targetPluginId: string | null;
  actorName: string | null;
  createdAt: string;
};

export function summarizeCandidate(row: typeof catalogCandidate.$inferSelect) {
  return {
    candidateId: row.candidateId,
    identity: row.identity,
    npmPackages: row.npmPackages,
    summary: row.summary,
    topics: row.topics,
    origins: row.origins,
    status: row.status,
    version: row.version,
    pluginId: row.pluginId,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function latestReviews(candidateIds: string[]) {
  if (candidateIds.length === 0) return new Map<string, ReviewSummary>();
  const rows = await catalogDatabase().selectDistinctOn([catalogReview.candidateId], {
    candidateId: catalogReview.candidateId, version: catalogReview.version, status: catalogReview.status,
    reason: catalogReview.reason, targetPluginId: catalogReview.targetPluginId,
    actorName: catalogReview.actorName, createdAt: catalogReview.createdAt,
  }).from(catalogReview)
    .where(inArray(catalogReview.candidateId, candidateIds))
    .orderBy(desc(catalogReview.candidateId), desc(catalogReview.version));
  const result = new Map<string, ReviewSummary>();
  for (const row of rows) {
    result.set(row.candidateId, {
      version: row.version,
      status: row.status,
      reason: row.reason,
      targetPluginId: row.targetPluginId,
      actorName: row.actorName,
      createdAt: row.createdAt.toISOString(),
    });
  }
  return result;
}

export async function getCandidate(candidateId: string) {
  const rows = await catalogDatabase().select().from(catalogCandidate)
    .where(eq(catalogCandidate.candidateId, candidateId)).limit(1);
  const row = rows[0];
  if (!row) return null;
  const [reviews, active, observation] = await Promise.all([
    catalogDatabase().select().from(catalogReview)
      .where(eq(catalogReview.candidateId, candidateId)).orderBy(desc(catalogReview.version)),
    catalogDatabase().select().from(catalogPluginRevision)
      .where(and(eq(catalogPluginRevision.pluginId, row.pluginId ?? ""), inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"])))
      .limit(1),
    latestObservation(),
  ]);
  return {
    ...summarizeCandidate(row),
    repositoryMetrics: candidateMetricsIndex(observation?.snapshot).get(row.identity),
    reviews: reviews.map((review) => ({
      id: review.id,
      version: review.version,
      status: review.status,
      reason: review.reason,
      targetPluginId: review.targetPluginId,
      actorName: review.actorName,
      createdAt: review.createdAt.toISOString(),
    })),
    activeDraft: active[0] ? summarizeRevision(active[0]) : null,
  };
}

export type RevisionSummary = {
  id: string;
  pluginId: string;
  state: RevisionState;
  version: number;
  intent: string;
  fields: Record<string, unknown>;
  mapping: Record<string, unknown> | null;
  icon: unknown;
  sourceCandidateId: string | null;
  baselineReleaseId: string | null;
  editorName: string | null;
  updatedAt: string;
};

export function summarizeRevision(row: typeof catalogPluginRevision.$inferSelect): RevisionSummary {
  return {
    id: row.id,
    pluginId: row.pluginId,
    state: row.state,
    version: row.version,
    intent: row.intent,
    fields: row.fields,
    mapping: row.mapping,
    icon: row.icon,
    sourceCandidateId: row.sourceCandidateId,
    baselineReleaseId: row.baselineReleaseId,
    editorName: row.editorName,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function releaseState(writer: Pick<CatalogWriter, "select"> = catalogDatabase()) {
  const rows = await writer.select().from(catalogReleaseState).limit(1);
  return rows[0] ?? null;
}

export async function activeRelease(writer: Pick<CatalogWriter, "select"> = catalogDatabase()) {
  const state = await releaseState(writer);
  if (!state?.activeReleaseId) return null;
  const rows = await writer.select().from(catalogRelease)
    .where(eq(catalogRelease.id, state.activeReleaseId)).limit(1);
  return rows[0] ?? null;
}

export async function activeBaseline(writer: Pick<CatalogWriter, "select"> = catalogDatabase()): Promise<{ release: typeof catalogRelease.$inferSelect; pkg: ReleaseInputPackage } | null> {
  const release = await activeRelease(writer);
  if (!release) return null;
  return { release, pkg: release.inputPackage };
}

export function baselineEditorial(pkg: ReleaseInputPackage | null | undefined): Editorial[] {
  if (!pkg) return [];
  return editorialRecord.array().parse(pkg.editorial);
}

export async function latestObservation() {
  const rows = await catalogDatabase().select().from(catalogObservation)
    .orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1);
  if (rows[0]) return { id: rows[0].id, snapshot: rows[0].snapshot };
  const baseline = await activeBaseline();
  return baseline ? { id: baseline.pkg.observation.id, snapshot: baseline.pkg.observation.snapshot } : null;
}

export async function listPlugins(input: { q?: string; status?: string | null; category?: string; limit?: number; cursor?: string | null; all?: boolean }) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const cursor = input.cursor && /^[a-z0-9-]{1,120}$/.test(input.cursor) ? input.cursor : null;
  if (input.cursor && !cursor) throw new AdminError(422, "INVALID_CURSOR");
  const baseline = await activeBaseline();
  const entries = baselineEditorial(baseline?.pkg);
  const registry = registryFromPackage(baseline?.pkg);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const plugins = await catalogDatabase().select().from(catalogPlugin)
    .orderBy(asc(catalogPlugin.id));
  const ids = plugins.map(({ id }) => id);
  const revisions = ids.length
    ? await catalogDatabase().select().from(catalogPluginRevision)
      .where(inArray(catalogPluginRevision.pluginId, ids))
      .orderBy(desc(catalogPluginRevision.createdAt))
    : [];
  const activeByPlugin = new Map<string, typeof catalogPluginRevision.$inferSelect>();
  const publishedByPlugin = new Map<string, typeof catalogPluginRevision.$inferSelect>();
  for (const revision of revisions) {
    if (["editing", "ready", "frozen"].includes(revision.state) && !activeByPlugin.has(revision.pluginId)) activeByPlugin.set(revision.pluginId, revision);
    if (revision.state === "published" && !publishedByPlugin.has(revision.pluginId)) publishedByPlugin.set(revision.pluginId, revision);
  }
  const rows = plugins.flatMap((plugin) => {
    const base = byId.get(plugin.id);
    const draft = activeByPlugin.get(plugin.id);
    const published = publishedByPlugin.get(plugin.id);
    const pendingRemoval = draft?.intent === "unpublish";
    const effectiveStatus = pendingRemoval ? "unpublished" : base?.publicationStatus ?? "draft";
    const name = (draft?.fields.name ?? published?.fields.name ?? base?.name ?? "") as string;
    const storedCategory = draft?.fields.category ?? base?.category ?? published?.fields.category;
    const category = resolveCategory(registry, storedCategory)?.id ?? (isCategoryId(storedCategory) ? storedCategory : "");
    const row = {
      id: plugin.id,
      name,
      author: String(draft?.fields.author ?? base?.author ?? ""),
      summary: String(draft?.fields.summary ?? base?.summary ?? ""),
      shortDescription: String((draft ? draft.fields.shortDescription : base?.shortDescription) ?? ""),
      tags: (draft?.fields.tags ?? base?.tags ?? []) as string[],
      sourceCheckedAt: String(draft?.fields.sourceCheckedAt ?? base?.sourceCheckedAt ?? ""),
      repositoryUrl: String(draft?.mapping?.repositoryUrl ?? base?.mapping?.repositoryUrl ?? ""),
      category,
      publicationStatus: effectiveStatus,
      pendingRemoval,
      publishedFeatured: base?.publicationStatus === "published" && Boolean(base.featured),
      draftState: draft?.state ?? null,
      draftVersion: draft?.version ?? 0,
      draftUpdatedAt: draft?.updatedAt.toISOString() ?? null,
      editorName: draft?.editorName ?? null,
      hasBaseline: !!base,
      baselineReleaseId: draft?.baselineReleaseId ?? null,
      baselineMatches: !draft || draft.baselineReleaseId === (baseline?.release.id ?? null),
    };
    return [row];
  });
  const needle = input.q?.toLowerCase();
  const matching = rows.filter((row) =>
    (!input.status || row.publicationStatus === input.status) &&
    (!needle || [row.id, row.name, row.author, row.summary, ...row.tags, row.category].some((value) => value.toLowerCase().includes(needle))));
  const categoryCounts = new Map<string, number>();
  for (const row of rows) {
    const category = row.category || "uncategorized";
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  }
  const filtered = input.category ? matching.filter(row =>
    (row.category || "uncategorized") === input.category) : matching;
  const start = cursor ? filtered.findIndex((row) => row.id > cursor) : 0;
  const offset = start < 0 ? filtered.length : start;
  const page = input.all ? filtered : filtered.slice(offset, offset + limit);
  const last = page.at(-1);
  const nextOffset = offset + page.length;
  return {
    items: page,
    nextCursor: nextOffset < filtered.length && last ? last.id : null,
    total: filtered.length,
    categoryCounts: Object.fromEntries(categoryCounts),
  };
}

export async function getPlugin(id: string) {
  const plugins = await catalogDatabase().select().from(catalogPlugin).where(eq(catalogPlugin.id, id)).limit(1);
  if (!plugins[0]) return null;
  const baseline = await activeBaseline();
  const base = baselineEditorial(baseline?.pkg).find((entry) => entry.id === id) ?? null;
  const revisions = await catalogDatabase().select().from(catalogPluginRevision)
    .where(eq(catalogPluginRevision.pluginId, id)).orderBy(desc(catalogPluginRevision.createdAt));
  const active = revisions.find((revision) => ["editing", "ready", "frozen"].includes(revision.state)) ?? null;
  const published = revisions.find((revision) => revision.state === "published") ?? null;
  return {
    id,
    baseline: base,
    baselineReleaseId: baseline?.release.id ?? null,
    active: active ? summarizeRevision(active) : null,
    published: published ? summarizeRevision(published) : null,
    history: revisions.map((revision) => ({
      id: revision.id,
      state: revision.state,
      version: revision.version,
      editorName: revision.editorName,
      createdAt: revision.createdAt.toISOString(),
      publishedReleaseId: revision.publishedReleaseId,
    })),
  };
}

export async function listGroups(input: { q?: string; limit?: number; cursor?: string | null }) {
  const baseline = await activeBaseline();
  const baseGroups = (baseline?.pkg.groups ?? []) as { id: string; name: string; kind: string; publicationMode?: string; memberIds?: string[]; parentPluginId?: string; reason?: string }[];
  const revisions = await catalogDatabase().select().from(catalogGroupRevision).orderBy(desc(catalogGroupRevision.createdAt));
  const activeByGroup = new Map<string, typeof catalogGroupRevision.$inferSelect>();
  for (const revision of revisions) {
    if (["editing", "ready", "frozen"].includes(revision.state) && !activeByGroup.has(revision.groupId)) activeByGroup.set(revision.groupId, revision);
  }
  const ids = [...new Set([...baseGroups.map(({ id }) => id), ...activeByGroup.keys()])].sort();
  const needle = input.q?.toLowerCase();
  const filtered = ids.map((id) => {
    const base = baseGroups.find((group) => group.id === id);
    const draft = activeByGroup.get(id);
    const fields = (draft?.fields ?? {}) as { name?: string; kind?: string; publicationMode?: string; memberIds?: string[]; parentPluginId?: string; reason?: string };
    return {
      id,
      name: fields.name ?? base?.name ?? id,
      kind: fields.kind ?? base?.kind ?? "suite",
      publicationMode: fields.publicationMode ?? base?.publicationMode,
      memberIds: fields.memberIds ?? base?.memberIds ?? [],
      parentPluginId: fields.parentPluginId ?? base?.parentPluginId,
      reason: fields.reason ?? base?.reason ?? "",
      draftState: draft?.state ?? null,
      draftVersion: draft?.version ?? 0,
      baselineReleaseId: draft?.baselineReleaseId ?? null,
      baselineMatches: !draft || draft.baselineReleaseId === (baseline?.release.id ?? null),
    };
  }).filter((row) => !needle || [row.id, row.name].some((value) => value.toLowerCase().includes(needle)));
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const cursor = input.cursor && /^[a-z0-9-]{1,120}$/.test(input.cursor) ? input.cursor : null;
  const start = cursor ? filtered.findIndex((row) => row.id > cursor) : 0;
  const offset = start < 0 ? filtered.length : start;
  const page = filtered.slice(offset, offset + limit);
  const last = page.at(-1);
  return { items: page, nextCursor: offset + page.length < filtered.length && last ? last.id : null, total: filtered.length };
}

export async function getGroup(id: string) {
  const baseline = await activeBaseline();
  const base = ((baseline?.pkg.groups ?? []) as { id?: string }[]).find((group) => group.id === id) ?? null;
  const revisions = await catalogDatabase().select().from(catalogGroupRevision)
    .where(eq(catalogGroupRevision.groupId, id)).orderBy(desc(catalogGroupRevision.createdAt));
  const active = revisions.find((revision) => ["editing", "ready", "frozen"].includes(revision.state)) ?? null;
  return {
    id,
    baseline: base,
    active: active ? {
      id: active.id,
      state: active.state,
      version: active.version,
      fields: active.fields,
      baselineReleaseId: active.baselineReleaseId,
      editorName: active.editorName,
    } : null,
    history: revisions.map((revision) => ({
      id: revision.id, state: revision.state, version: revision.version, createdAt: revision.createdAt.toISOString(),
    })),
  };
}

export async function getLogo(sha256: string) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
  const rows = await catalogDatabase().select().from(catalogLogoAsset)
    .where(eq(catalogLogoAsset.sha256, sha256)).limit(1);
  return rows[0] ?? null;
}

export async function logoAssetMap(shas: string[]) {
  if (!shas.length) return {};
  const rows = await catalogDatabase().select().from(catalogLogoAsset).where(inArray(catalogLogoAsset.sha256, shas));
  return Object.fromEntries(rows.map((row) => [row.sha256, {
    sha256: row.sha256, contentType: row.contentType, bytesBase64: row.bytesBase64, width: row.width, height: row.height,
  }]));
}

/** Read the history table and its version markers from the same database snapshot. */
export async function listReleaseHistory(limit = 30) {
  const release = catalogRelease;
  const rows = await catalogDatabase().select({
    id: release.id, status: release.status, baselineReleaseId: release.baselineReleaseId,
    sourceCommit: release.sourceCommit, dataFingerprint: release.dataFingerprint, createdAt: release.createdAt,
    affectedCount: sql<number>`jsonb_array_length(${release.affectedPluginIds})`,
    active: sql<boolean>`${release.id} is not distinct from ${catalogReleaseState.activeReleaseId}`,
    previous: sql<boolean>`${release.id} is not distinct from ${catalogReleaseState.previousReleaseId}`,
  }).from(release).leftJoin(catalogReleaseState, eq(catalogReleaseState.id, true))
    .orderBy(desc(release.createdAt), desc(release.id)).limit(Math.min(Math.max(limit, 1), 100));
  return rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

export async function listReleases(limit = 25) {
  const rows = await catalogDatabase().select().from(catalogRelease)
    .orderBy(desc(catalogRelease.createdAt), desc(catalogRelease.id)).limit(Math.min(Math.max(limit, 1), 100));
  const state = await releaseState();
  return rows.map((release) => ({
    id: release.id,
    status: release.status,
    baselineReleaseId: release.baselineReleaseId,
    sourceCommit: release.sourceCommit,
    dataFingerprint: release.dataFingerprint,
    affectedPluginIds: release.affectedPluginIds,
    note: release.note,
    operatorName: release.operatorName,
    createdAt: release.createdAt.toISOString(),
    finishedAt: release.finishedAt?.toISOString() ?? null,
    buildDirectory: release.buildDirectory,
    active: state?.activeReleaseId === release.id,
    previous: state?.previousReleaseId === release.id,
  }));
}

export async function getRelease(id: string) {
  const rows = await catalogDatabase().select().from(catalogRelease).where(eq(catalogRelease.id, id)).limit(1);
  const release = rows[0];
  if (!release) return null;
  const state = await releaseState();
  return {
    id: release.id,
    status: release.status,
    baselineReleaseId: release.baselineReleaseId,
    sourceCommit: release.sourceCommit,
    dataFingerprint: release.dataFingerprint,
    affectedPluginIds: release.affectedPluginIds,
    note: release.note,
    operatorName: release.operatorName,
    createdAt: release.createdAt.toISOString(),
    finishedAt: release.finishedAt?.toISOString() ?? null,
    buildDirectory: release.buildDirectory,
    buildIdentity: release.buildIdentity,
    active: state?.activeReleaseId === release.id,
    previous: state?.previousReleaseId === release.id,
    intent: state?.intent ?? null,
    counts: {
      editorial: release.inputPackage.editorial.length,
      reviews: release.inputPackage.reviews.length,
      groups: release.inputPackage.groups.length,
      assets: Object.keys(release.inputPackage.assets ?? {}).length,
    },
  };
}

/**
 * Finds an existing candidate by either identity clue: numeric repo ID or
 * canonical repository URL, matched with the same subpath, plus npm packages.
 * Manual entry and the daily collector share this lookup so a URL-only row and
 * a repo-ID row converge instead of creating two pending candidates.
 */
export async function findCandidateByAliases(
  tx: CatalogTransaction,
  identity: Identity,
  npmPackages: readonly string[],
) {
  const subpath = identity.subpath ?? "";
  const aliases: SQL[] = [];
  if (identity.repoId !== null) aliases.push(sql`${catalogCandidate.identity}->>'repoId' = ${String(identity.repoId)}`);
  if (identity.repositoryUrl) {
    aliases.push(sql`lower(${catalogCandidate.identity}->>'repositoryUrl') = ${identity.repositoryUrl.toLowerCase()}`);
  }
  if (npmPackages.length) {
    const list = sql.join(npmPackages.map((pkg) => sql`${pkg.toLowerCase()}`), sql`, `);
    aliases.push(sql`exists (select 1 from jsonb_array_elements_text(${catalogCandidate.npmPackages}) as pkg where lower(pkg) in (${list}))`);
  }
  if (!aliases.length) return null;
  const rows = await tx.select().from(catalogCandidate)
    .where(sql`${catalogCandidate.identity}->>'subpath' = ${subpath} and (${sql.join(aliases, sql` or `)})`)
    .limit(10);
  const exactRepo = identity.repoId === null ? undefined : rows.find((row) => row.identity.repoId === identity.repoId);
  const exactUrl = identity.repositoryUrl
    ? rows.find((row) => row.identity.repositoryUrl?.toLowerCase() === identity.repositoryUrl!.toLowerCase())
    : undefined;
  return exactRepo ?? exactUrl ?? rows[0] ?? null;
}

export async function candidateIdentities(ids: string[]) {  if (!ids.length) return {};
  const rows = await catalogDatabase().select({ candidateId: catalogCandidate.candidateId, identity: catalogCandidate.identity })
    .from(catalogCandidate).where(inArray(catalogCandidate.candidateId, ids));
  return Object.fromEntries(rows.map((row) => [row.candidateId, row.identity as Identity]));
}

/** Ready drafts and group revisions that can be frozen by a release. */
export async function readyRevisions() {
  const plugins = await catalogDatabase().select().from(catalogPluginRevision)
    .where(eq(catalogPluginRevision.state, "ready")).orderBy(asc(catalogPluginRevision.updatedAt));
  const groups = await catalogDatabase().select().from(catalogGroupRevision)
    .where(eq(catalogGroupRevision.state, "ready")).orderBy(asc(catalogGroupRevision.updatedAt));
  const [category] = await catalogDatabase().select({
    id: catalogCategoryRevision.id, version: catalogCategoryRevision.version,
  }).from(catalogCategoryRevision).where(eq(catalogCategoryRevision.state, "ready")).limit(1);
  return {
    category: category ?? null,
    plugins: plugins.map((row) => ({
      id: row.id,
      pluginId: row.pluginId,
      version: row.version,
      intent: row.intent,
      name: typeof row.fields.name === "string" ? row.fields.name : row.pluginId,
      editorName: row.editorName,
      updatedAt: row.updatedAt.toISOString(),
    })),
    groups: groups.map((row) => ({
      id: row.id,
      groupId: row.groupId,
      version: row.version,
      deleted: (row.fields as { deleted?: unknown }).deleted === true,
      name: typeof row.fields.name === "string" ? row.fields.name : row.groupId,
      editorName: row.editorName,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function catalogCounts() {
  const [plugins, candidates, ready, releases] = await Promise.all([
    catalogDatabase().select({ id: catalogPlugin.id }).from(catalogPlugin),
    catalogDatabase().select({ id: catalogCandidate.candidateId, status: catalogCandidate.status }).from(catalogCandidate),
    catalogDatabase().select({ id: catalogPluginRevision.id }).from(catalogPluginRevision)
      .where(inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"])),
    catalogDatabase().select({ id: catalogRelease.id, status: catalogRelease.status }).from(catalogRelease),
  ]);
  return {
    plugins: plugins.length,
    candidates: candidates.length,
    pending: candidates.filter(({ status }) => status === "pending").length,
    activeDrafts: ready.length,
    releases: releases.filter(({ status }) => status === "succeeded").length,
  };
}
