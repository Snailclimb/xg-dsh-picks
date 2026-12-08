import { publicationEligibilityProblems } from "../../../scripts/data/publication-eligibility";
import { and, eq, inArray } from "drizzle-orm";
import type { Catalog, Plugin } from "../../data/catalog-types";
import { pluginIconKey } from "../../data/plugin-icons";
import { isCategoryId, resolveCategory } from "../../data/category-ids";
import { currentCategoryDraft } from "./category-drafts";
import { registryFromPackage } from "./category-validation";
import { type Editorial } from "../../../scripts/data/schema";
import { catalogDatabase } from "./db";
import { baselineIcon } from "./icons";
import { catalogPluginRevision, catalogReview } from "./schema";
import { canonicalJson } from "../preview-version";
import { projectRelease } from "./projection";
import {
  activeBaseline,
  candidateIdentities,
  getPlugin,
  latestObservation,
  logoAssetMap,
} from "./store";
import { summarizeRevision } from "./store";

function stripWorkflow(entry: Editorial) {
  const { id: _id, candidateId: _candidateId, publicationStatus: _publicationStatus, verification: _verification, mapping: _mapping, ...fields } = entry;
  return fields;
}

function sameJson(a: unknown, b: unknown) {
  // jsonb reorders object keys; compare the canonical form, not raw strings.
  return JSON.stringify(canonicalJson(a ?? null)) === JSON.stringify(canonicalJson(b ?? null));
}

function show(value: unknown) {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 1);
}

export function fieldDiff(baseline: Editorial | null, fields: Record<string, unknown>, mapping: unknown, icon: unknown, baselineIconValue: unknown) {
  const before = baseline ? stripWorkflow(baseline) as Record<string, unknown> : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(fields)])].sort();
  const diff = keys.filter((key) => !sameJson(before[key], fields[key])).map((key) => ({
    field: key, before: show(before[key]), after: show(fields[key]),
  }));
  if (!sameJson(baseline?.mapping, mapping)) {
    diff.push({ field: "mapping", before: show(baseline?.mapping), after: show(mapping) });
  }
  if (!sameJson(baselineIconValue, icon)) {
    diff.push({ field: "icon", before: show(baselineIconValue), after: show(icon) });
  }
  return diff;
}

function fallbackPlugin(input: {
  id: string;
  fields: Record<string, unknown>;
  mapping: unknown;
}): Plugin {
  const fields = input.fields;
  const category = isCategoryId(fields.category) ? fields.category : "interface";
  const mapping = input.mapping as { repositoryUrl?: string; subpath?: string } | null;
  const install = fields.install as { command?: string; environment?: string } | undefined;
  return {
    id: input.id,
    name: typeof fields.name === "string" && fields.name ? fields.name : input.id,
    author: typeof fields.author === "string" ? fields.author : "待填写",
    repositoryUrl: mapping?.repositoryUrl ?? "https://github.com/",
    ...(mapping?.subpath ? { subpath: mapping.subpath } : {}),
    summary: typeof fields.summary === "string" ? fields.summary : "草稿尚未填写摘要。",
    ...(typeof fields.shortDescription === "string" ? { shortDescription: fields.shortDescription } : {}),
    ...(typeof fields.introImageUrl === "string" ? { introImageUrl: fields.introImageUrl } : {}),
    category,
    tags: Array.isArray(fields.tags) && fields.tags.length === 2 ? [String(fields.tags[0]), String(fields.tags[1])] : ["草稿", "待补全"],
    aliases: Array.isArray(fields.aliases) ? fields.aliases.map(String) : [],
    platforms: typeof fields.platforms === "string" ? fields.platforms : "待填写",
    cost: typeof fields.cost === "string" ? fields.cost : "待填写",
    requirements: typeof fields.requirements === "string" ? fields.requirements : "待填写",
    limitations: typeof fields.limitations === "string" ? fields.limitations : "待填写",
    ...(install?.command && install.environment ? { install: { command: String(install.command), environment: String(install.environment) } } : {}),
    ...(typeof fields.featured === "string" ? { featured: fields.featured } : {}),
    infoSource: typeof fields.infoSource === "string" ? fields.infoSource : "待填写",
    ...(typeof fields.sourceDocUrl === "string" ? { sourceDocUrl: fields.sourceDocUrl } : {}),
    verification: "已收录",
    sourceCheckedAt: typeof fields.sourceCheckedAt === "string" ? fields.sourceCheckedAt : "待填写",
    metrics: { github: null, npm: { state: "unknown", name: null, version: null, downloads: null } },
  };
}

export async function buildPluginPreview(pluginId: string) {
  const detail = await getPlugin(pluginId);
  if (!detail) return null;
  const baseline = await activeBaseline();
  const observation = await latestObservation();
  if (!baseline || !observation) return null;
  const revisions = await dbActiveRevision(pluginId);
  const revision = revisions[0] ?? null;
  const candidateId = revision?.sourceCandidateId ?? detail.baseline?.candidateId ?? null;
  const candidateIds = candidateId ? [candidateId] : [];
  const identities = await candidateIdentities(candidateIds);
  const reviews = candidateId ? await reviewsFor(candidateId) : [];
  const logoShas = revision?.icon && revision.icon.kind === "logo" ? [revision.icon.sha256] : [];
  const logoAssets = await logoAssetMap(logoShas);
  const categoryDraft = await currentCategoryDraft();
  const projection = projectRelease({
    baseline: baseline.pkg,
    revisions: revision ? [revision] : [],
    groupRevisions: [],
    categoryDraft: categoryDraft?.definitions,
    reviewRows: reviews,
    candidateIdentities: identities,
    logoAssets,
    observation: observation.snapshot,
    generatedAt: new Date().toISOString(),
  });
  projection.blockers.push(...publicationEligibilityProblems(projection.editorial, observation.snapshot));
  const catalogPlugin = (projection.catalog as Catalog | null)?.plugins.find((plugin) => plugin.id === pluginId) ?? null;
  const fields = revision
    ? { ...(detail.baseline ? stripWorkflow(detail.baseline) : {}), ...revision.fields }
    : detail.baseline ? stripWorkflow(detail.baseline) : {};
  const mapping = revision?.mapping ?? detail.baseline?.mapping ?? null;
  const baselineIconValue = detail.baseline ? baselineIcon(baseline.pkg, pluginId, detail.baseline.category) : null;
  const icon = revision?.icon ?? baselineIconValue;
  const plugin = catalogPlugin ?? fallbackPlugin({ id: pluginId, fields, mapping });
  const categoryLabel = resolveCategory(categoryDraft?.definitions ?? registryFromPackage(baseline.pkg), plugin.category)?.label;
  return {
    id: pluginId,
    baselineReleaseId: baseline.release.id,
    baselineMatches: !revision || revision.baselineReleaseId === baseline.release.id,
    draft: revision ? summarizeRevision(revision) : null,
    plugin,
    categoryLabel,
    catalogReady: !!catalogPlugin && projection.blockers.length === 0,
    blockers: projection.blockers,
    fingerprint: projection.fingerprint,
    diff: fieldDiff(detail.baseline, fields, mapping, icon, baselineIconValue),
    icon,
    iconKey: icon?.kind === "icon" ? icon.key : pluginIconKey({ id: pluginId, category: catalogPlugin?.category ?? String(fields.category ?? "interface") }),
    logoPreview: icon && icon.kind === "logo" ? "/admin/api/logos/" + icon.sha256 : null,
  };
}

async function dbActiveRevision(pluginId: string) {
  return catalogDatabase().select().from(catalogPluginRevision)
    .where(and(eq(catalogPluginRevision.pluginId, pluginId), inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"])))
    .limit(1);
}

async function reviewsFor(candidateId: string) {
  const rows = await catalogDatabase().select().from(catalogReview)
    .where(eq(catalogReview.candidateId, candidateId));
  return rows.map((row) => ({
    candidateId: row.candidateId,
    version: row.version,
    status: row.status,
    targetPluginId: row.targetPluginId,
    sourceMapping: row.sourceMapping,
    reason: row.reason,
  }));
}
