import { resolveCategory, type CategoryDefinition } from "../../data/category-ids";
import { categoryDefinitions, categoryProblems, registryFromPackage } from "./category-validation";
import { shanghaiDay } from "../../lib/collection-date";
import {
  directoryGroups,
  editorialRecord,
  identityKey,
  review as reviewSchema,
  type Editorial,
  type Identity,
  type Observations,
  type Review,
} from "../../../scripts/data/schema";
import { checkDirectoryGroups } from "../../../scripts/data/groups";
import { checkIconManifest } from "../../../scripts/data/icons";
import { compileCatalog } from "../../../scripts/data/catalog";
import type { AuthorLogo, IconManifest, PluginIconKey } from "../../data/plugin-icons";
import { dataVersion } from "../preview-version";
import { materializeIconFor, materializeManifest } from "./materialize";
import type { catalogGroupRevision, catalogPluginRevision, ReleaseInputPackage } from "./schema";

export type PluginRevisionRow = typeof catalogPluginRevision.$inferSelect;
export type GroupRevisionRow = typeof catalogGroupRevision.$inferSelect;

export type ReviewRow = {
  candidateId: string;
  version: number;
  status: "pending" | "approved" | "needs-info" | "rejected";
  targetPluginId: string | null;
  sourceMapping: unknown;
  reason: string;
};

export type ProjectionBlocker = { path: string; message: string };

export type ProjectionResult = {
  blockers: ProjectionBlocker[];
  editorial: Editorial[];
  categories?: CategoryDefinition[];
  groups: ReturnType<typeof directoryGroups.parse>;
  reviews: Review[];
  manifest: IconManifest;
  assets: ReleaseInputPackage["assets"];
  fingerprint: string | null;
  affectedPluginIds: string[];
  catalog: ReturnType<typeof compileCatalog> | null;
};

type ProjectionInput = {
  baseline: ReleaseInputPackage;
  revisions: PluginRevisionRow[];
  groupRevisions: GroupRevisionRow[];
  categoryDraft?: CategoryDefinition[];
  reviewRows: ReviewRow[];
  candidateIdentities: Record<string, Identity>;
  logoAssets: Record<string, { sha256: string; contentType: string; bytesBase64: string; width: number; height: number }>;
  observation: Observations;
  generatedAt: string;
};

function logoExtension(contentType: string) {
  return contentType === "image/png" ? "png" : "webp";
}

/**
 * Builds the exact public projection for a release. It never reads the dirty
 * working tree: the baseline comes from the frozen input package and edits come
 * from revision rows. The same function is used by the export preview and the
 * CLI fingerprint check.
 */
export function projectRelease(input: ProjectionInput): ProjectionResult {
  const blockers: ProjectionBlocker[] = [];
  const baselineEntries = editorialRecord.array().safeParse(input.baseline.editorial);
  if (!baselineEntries.success) {
    return {
      blockers: baselineEntries.error.issues.map((issue) => ({ path: "baseline." + issue.path.join("."), message: issue.message })),
      editorial: [], groups: [], reviews: [], manifest: { iconByPlugin: {}, authorLogos: {} }, assets: {},
      fingerprint: null, affectedPluginIds: [], catalog: null,
    };
  }

  const entries = new Map<string, Editorial>(baselineEntries.data.map((entry) => [entry.id, {
    ...entry, addedAt: entry.publicationStatus === "draft" ? undefined : entry.addedAt ?? input.baseline.reviews.find(review => review.pluginId === entry.id && review.status === "approved")?.reviewedAt,
  }]));
  const iconByPlugin: Record<string, PluginIconKey> = { ...input.baseline.icons.iconByPlugin };
  const authorLogos: Record<string, AuthorLogo> = { ...input.baseline.icons.authorLogos };
  const assets: ReleaseInputPackage["assets"] = { ...input.baseline.assets };

  for (const revision of input.revisions) {
    const baseline = entries.get(revision.pluginId);
    const candidateId = revision.sourceCandidateId ?? baseline?.candidateId;
    if (!candidateId) {
      blockers.push({ path: "plugin." + revision.pluginId + ".candidateId", message: "草稿缺少来源候选" });
      continue;
    }
    const mapping = revision.mapping ?? baseline?.mapping;
    if (!mapping) {
      blockers.push({ path: "plugin." + revision.pluginId + ".mapping", message: "草稿缺少来源映射" });
      continue;
    }
    const merged = revision.fields as Record<string, unknown>;
    const parsed = editorialRecord.safeParse({
      ...merged,
      addedAt: baseline?.addedAt ?? (revision.intent !== "unpublish" ? shanghaiDay(input.generatedAt) : undefined),
      id: revision.pluginId,
      candidateId,
      verification: "已收录",
      publicationStatus: revision.intent === "unpublish" ? "unpublished" : "published",
      mapping,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        blockers.push({ path: "plugin." + revision.pluginId + "." + issue.path.join("."), message: issue.message });
      }
      continue;
    }
    entries.set(revision.pluginId, parsed.data);

    if (revision.intent === "unpublish") {
      delete iconByPlugin[revision.pluginId];
      delete authorLogos[revision.pluginId];
      continue;
    }
    const icon = revision.icon;
    if (!icon) {
      blockers.push({ path: "plugin." + revision.pluginId + ".icon", message: "发布条目缺少图标配置" });
      continue;
    }
    if (icon.kind === "icon") {
      delete authorLogos[revision.pluginId];
      iconByPlugin[revision.pluginId] = icon.key;
      continue;
    }
    const asset = input.logoAssets[icon.sha256] ?? Object.values(input.baseline.assets).find((item) => item.sha256 === icon.sha256);
    if (!asset) {
      blockers.push({ path: "plugin." + revision.pluginId + ".icon", message: "Logo 文件缺失或未登记" });
      continue;
    }
    if (!icon.sourceUrl.startsWith("https://") || !icon.sourceLabel.trim() || !icon.basis.trim() ||
        !/^\d{4}-\d{2}-\d{2}$/.test(icon.checkedAt)) {
      blockers.push({ path: "plugin." + revision.pluginId + ".icon", message: "Logo 缺少来源说明、使用依据或核对日期" });
      continue;
    }
    const path = "/plugin-icons/" + revision.pluginId + "." + icon.sha256.slice(0, 8) + "." + logoExtension(asset.contentType);
    delete iconByPlugin[revision.pluginId];
    authorLogos[revision.pluginId] = {
      path, sourceUrl: icon.sourceUrl, sourceLabel: icon.sourceLabel, checkedAt: icon.checkedAt, basis: icon.basis,
    };
    assets[path] = {
      sha256: icon.sha256, path, contentType: asset.contentType, bytesBase64: asset.bytesBase64,
      width: asset.width, height: asset.height,
    };
  }

  const parsedCategories = categoryDefinitions.safeParse(input.categoryDraft ?? registryFromPackage(input.baseline));
  if (!parsedCategories.success) {
    blockers.push(...parsedCategories.error.issues.map(issue => ({ path: "categories." + issue.path.join("."), message: issue.message })));
  }
  const registry = parsedCategories.success ? parsedCategories.data : [];
  blockers.push(...categoryProblems(registry, registryFromPackage(input.baseline)));
  const affected = new Set(input.revisions.map(({ pluginId }) => pluginId));
  const editorial = [...entries.values()].map(entry => {
    const destination = resolveCategory(registry, entry.category);
    if (!destination) {
      blockers.push({ path: "plugin." + entry.id + ".category", message: "分类不在本次发布中，请同时选中分类草稿或调整归类" });
      return entry;
    }
    if (destination.id === entry.category) return entry;
    affected.add(entry.id);
    return { ...entry, category: destination.id };
  });
  const categories = input.categoryDraft || input.baseline.categories ? registry : undefined;
  const publishedEntries = editorial.filter(({ publicationStatus }) => publicationStatus === "published");
  const published = new Set(publishedEntries.map(({ id }) => id));

  // Icon manifests must not retain references to unpublished or removed plugins.
  for (const id of Object.keys(iconByPlugin)) if (!published.has(id)) delete iconByPlugin[id];
  for (const id of Object.keys(authorLogos)) if (!published.has(id)) delete authorLogos[id];
  for (const path of Object.keys(assets)) {
    const owner = Object.values(authorLogos).find((logo) => logo.path === path);
    if (!owner) delete assets[path];
  }

  const groupFields = new Map<string, unknown>();
  for (const value of Array.isArray(input.baseline.groups) ? input.baseline.groups : []) {
    const row = value as { id?: unknown };
    if (row && typeof row.id === "string") groupFields.set(row.id, value);
  }
  for (const revision of input.groupRevisions) {
    const fields = revision.fields as { deleted?: unknown };
    if (fields && fields.deleted === true) groupFields.delete(revision.groupId);
    else groupFields.set(revision.groupId, revision.fields);
  }
  const parsedGroups = directoryGroups.safeParse([...groupFields.values()]);
  if (!parsedGroups.success) {
    for (const issue of parsedGroups.error.issues) {
      blockers.push({ path: "group." + issue.path.join("."), message: issue.message });
    }
  }
  const groups = parsedGroups.success ? parsedGroups.data : [];

  // Point at the concrete missing parent/member before the aggregate validator.
  for (const group of groups) {
    const ids = [group.parentPluginId, ...group.memberIds, ...(group.standaloneIds ?? [])].filter(Boolean) as string[];
    if (group.parentPluginId && !published.has(group.parentPluginId)) {
      blockers.push({ path: "group." + group.id + ".parentPluginId", message: "缺父级：" + group.parentPluginId });
    }
    for (const id of ids) {
      if (!published.has(id)) blockers.push({ path: "group." + group.id + ".members", message: "缺成员或成员已下架：" + id });
    }
    if (new Set(ids).size < 2) blockers.push({ path: "group." + group.id + ".members", message: "分组至少需要两个插件" });
  }

  // One effective approved decision per published plugin.
  const reviewRows: ReviewRow[] = [...input.reviewRows];
  const byCandidate = new Map<string, { version: number; review: Review }>();
  const baselineReviews = Array.isArray(input.baseline.reviews) ? input.baseline.reviews : [];
  for (const value of baselineReviews) {
    const parsed = reviewSchema.safeParse(value);
    if (parsed.success) byCandidate.set(parsed.data.candidateId, { version: 0, review: parsed.data });
  }
  for (const row of reviewRows) {
    const identity = row.sourceMapping
      ? identityFromMapping(row.sourceMapping)
      : input.candidateIdentities[row.candidateId];
    if (!identity) {
      blockers.push({ path: "review." + row.candidateId, message: "审核记录缺少候选身份" });
      continue;
    }
    const mapping = row.sourceMapping as { npm?: { name?: string | null } } | null;
    const parsed = reviewSchema.safeParse({
      candidateId: row.candidateId,
      identity,
      status: row.status,
      reason: row.reason,
      reviewedAt: shanghaiDay(input.generatedAt),
      // A rejected duplicate may point at a target in the review table, but
      // the exported review schema only carries pluginId for approvals.
      pluginId: row.status === "approved" ? row.targetPluginId : null,
      npmPackage: mapping?.npm?.name ?? null,
    });
    if (!parsed.success) {
      blockers.push({ path: "review." + row.candidateId, message: parsed.error.issues[0]?.message ?? "审核记录无效" });
      continue;
    }
    const previous = byCandidate.get(row.candidateId);
    if (!previous || row.version >= previous.version) byCandidate.set(row.candidateId, { version: row.version, review: parsed.data });
  }

  const approvedByPlugin = new Map<string, Review>();
  const others: Review[] = [];
  for (const { review } of byCandidate.values()) {
    if (review.status === "approved" && review.pluginId) {
      // Historical approvals stay in the database; a release carries exactly
      // one effective approval per plugin.
      // A source migration keeps the plugin ID but has a newly reviewed
      // candidate. Select the approval named by this release's editorial row.
      if (review.candidateId === entries.get(review.pluginId)?.candidateId) approvedByPlugin.set(review.pluginId, review);
    } else {
      others.push(review);
    }
  }

  const effective: Review[] = [...others];
  for (const entry of publishedEntries) {
    const decision = approvedByPlugin.get(entry.id);
    if (!decision || decision.candidateId !== entry.candidateId ||
        identityKey(decision.identity) !== identityKey(entry.mapping) ||
        decision.npmPackage !== entry.mapping.npm.name) {
      blockers.push({
        path: "plugin." + entry.id + ".review",
        message: "发布条目缺少与生效映射一致的批准记录",
      });
      continue;
    }
    effective.push(decision);
  }

  let fingerprint: string | null = null;
  let catalog: ReturnType<typeof compileCatalog> | null = null;
  const manifest = materializeManifest({ iconByPlugin, authorLogos });
  if (blockers.length === 0) {
    try {
      checkDirectoryGroups(groups, editorial.filter(({ publicationStatus }) => publicationStatus === "published"));
      catalog = compileCatalog(editorial, effective, input.observation, input.generatedAt);
      checkIconManifest(catalog.plugins, manifest, null);
      fingerprint = dataVersion(
        catalog.plugins,
        groups,
        catalog.plugins.map((plugin) => materializeIconFor(plugin, manifest)),
        categories,
      );
    } catch (error) {
      catalog = null;
      blockers.push({ path: "release", message: error instanceof Error ? error.message : "发布数据校验失败" });
    }
  }

  return {
    blockers,
    editorial,
    categories,
    groups,
    reviews: effective,
    manifest,
    assets,
    fingerprint,
    affectedPluginIds: [...affected],
    catalog,
  };
}

export function identityFromMapping(value: unknown): Identity | null {
  if (!value || typeof value !== "object") return null;
  const mapping = value as { repositoryUrl?: unknown; repoId?: unknown; subpath?: unknown };
  if (typeof mapping.repositoryUrl !== "string" || (typeof mapping.repoId !== "number" && mapping.repoId !== null)) return null;
  return {
    repositoryUrl: mapping.repositoryUrl,
    repoId: mapping.repoId as number | null,
    subpath: typeof mapping.subpath === "string" ? mapping.subpath : "",
  };
}
