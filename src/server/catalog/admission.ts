import { createHash } from "node:crypto";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { directoryGroups, mappedFiles, type Editorial, type Identity, type Observations } from "../../../scripts/data/schema";
import { candidateLockKey } from "./config";
import { catalogDatabase, type CatalogTransaction } from "./db";
import { catalogErasureLockKey, erasedCandidateDigests, erasedDigest } from "./erased-identities";
import { categoryFallbackIcon } from "./icons";
import { catalogCandidate, catalogErasedIdentity, catalogGroupRevision, catalogPlugin, catalogPluginRevision, catalogReview, type PluginIconConfig, type ReleaseInputPackage } from "./schema";
import { tryCatalogTransactionLock } from "./lock";
import { recordAudit } from "../admin/audit";
import { activeBaseline, baselineEditorial } from "./store";
import { candidateIdentityKey } from "./validation";

export type Admission = {
  id: string;
  icon?: Extract<PluginIconConfig, { kind: "logo" }>;
  fields: Omit<Editorial, "id" | "candidateId" | "mapping" | "verification" | "publicationStatus">;
  mapping: Editorial["mapping"];
  repository: NonNullable<Observations["repositories"][string]["repository"]>;
  reason: string;
};

export type AdmissionSource = {
  id: string; names: string[];
  mapping: Pick<Editorial["mapping"], "repoId" | "repositoryUrl" | "subpath"> & { npm: { name: string | null } };
};

function sameRepo(a: Identity, b: Identity) {
  return (a.repoId !== null && a.repoId === b.repoId) ||
    (!!a.repositoryUrl && a.repositoryUrl.toLowerCase() === b.repositoryUrl?.toLowerCase());
}

export function checkAdmissionBaseline(pkg: ReleaseInputPackage, source: AdmissionSource, reviewNeedsInfo = false) {
  const names = new Set([source.id, ...source.names].map(s => s.trim().toLowerCase()));
  const entries = baselineEditorial(pkg);
  const groups = directoryGroups.parse(pkg.groups);
  const matched = entries.find(entry => entry.id === source.id ||
    (sameRepo(entry.mapping, source.mapping) && entry.mapping.subpath === source.mapping.subpath) ||
    (entry.mapping.npm.name && entry.mapping.npm.name === source.mapping.npm.name));
  if (matched) {
    const suite = groups.find(g => g.publicationMode === "suite" && g.memberIds.includes(matched.id) &&
      g.parentPluginId !== matched.id && !g.standaloneIds?.includes(matched.id));
    throw new Error(suite ? "已作为套件收录：" + suite.parentPluginId :
      ({ unpublished: "已下架", draft: "已有草稿", published: "已收录" }[matched.publicationStatus]) + "：" + matched.id);
  }
  const byName = entries.find(e => [e.id, e.name, ...e.aliases].some(n => names.has(n.trim().toLowerCase())));
  if (byName) throw new Error("名称或旧别名与已有插件冲突：" + byName.id);
  const sameRepository = new Set(entries.filter(e => sameRepo(e.mapping, source.mapping)).map(e => e.id));
  const suite = groups.find(g => g.kind === "suite" && g.parentPluginId && sameRepository.has(g.parentPluginId));
  if (suite) throw new Error("同仓库已有套件，需核实独立安装例外：" + suite.parentPluginId);
  for (const review of pkg.reviews) {
    if (reviewNeedsInfo && review.status === "needs-info") continue;
    if (((sameRepo(review.identity, source.mapping) && review.identity.subpath === source.mapping.subpath) ||
        (review.npmPackage && review.npmPackage === source.mapping.npm.name)) && review.status !== "pending") {
      throw new Error("已有审核记录：" + review.candidateId + " (" + review.status + ")");
    }
  }
}

async function checkStoredSource(tx: CatalogTransaction, source: Pick<AdmissionSource, "id" | "mapping">, lock: boolean, reviewNeedsInfo = false) {
  const { id, mapping } = source;
  const identity = { repositoryUrl: mapping.repositoryUrl, repoId: mapping.repoId, subpath: mapping.subpath };
  const packages = mapping.npm.name ? [mapping.npm.name] : [];
  const identityKey = candidateIdentityKey(identity, packages)!;
  const matches = tx.select().from(catalogCandidate).where(sql`
    ((${catalogCandidate.identity}->>'repoId' = ${String(mapping.repoId)} or
    lower(${catalogCandidate.identity}->>'repositoryUrl') = ${mapping.repositoryUrl.toLowerCase()})
    and ${catalogCandidate.identity}->>'subpath' = ${mapping.subpath})
    or ${catalogCandidate.npmPackages} ? ${mapping.npm.name ?? ""}`);
  const rows = await (lock ? matches.for("update") : matches);
  if (rows.length > 1) throw new Error("多个候选匹配同一来源，请核对仓库和包名");
  const existing = rows[0];
  if (existing && ((existing.identity.repoId !== null && existing.identity.repoId !== mapping.repoId) ||
      (existing.identity.repositoryUrl && (!sameRepo(existing.identity, identity) || existing.identity.subpath !== mapping.subpath)))) {
    throw new Error("已有候选的来源与本次安装单元冲突：" + existing.candidateId);
  }
  if (existing && (existing.pluginId || !(reviewNeedsInfo && existing.status === "needs-info") &&
      (existing.status !== "pending" || existing.version !== 1))) {
    throw new Error("已有审核决定：" + existing.candidateId + " (" + existing.status + ")");
  }
  const candidateId = existing?.candidateId ?? "candidate-" + createHash("sha256").update(identityKey).digest("hex").slice(0, 24);
  const digests = [erasedDigest("plugin", id), ...erasedCandidateDigests(candidateId, identity, packages)];
  if ((await tx.select().from(catalogErasedIdentity).where(inArray(catalogErasedIdentity.digest, digests)).limit(1)).length)
    throw new Error("此插件或来源已有永久删除记录");
  const [history] = await tx.select({ candidateId: catalogReview.candidateId, status: catalogReview.status })
    .from(catalogReview).where(sql`
      ((${catalogReview.sourceMapping}->>'repoId' = ${String(mapping.repoId)}
        or lower(${catalogReview.sourceMapping}->>'repositoryUrl') = ${mapping.repositoryUrl.toLowerCase()})
        and ${catalogReview.sourceMapping}->>'subpath' = ${mapping.subpath}
        or ${catalogReview.sourceMapping}->'npm'->>'name' = ${mapping.npm.name ?? ""})
      and not (${reviewNeedsInfo} and ${catalogReview.status} = 'needs-info' and ${catalogReview.candidateId} = ${candidateId})
    `).limit(1);
  if (history) throw new Error("匹配历史审核的来源：" + history.candidateId + " (" + history.status + ")");
  return { existing, candidateId, identity, identityKey, packages };
}

// Avoid generating copy or uploading assets for known decisions. Repeat inside the release transaction.
export async function precheckAdmission(source: Pick<AdmissionSource, "id" | "mapping">, reviewNeedsInfo = false) {
  await catalogDatabase().transaction(async tx => {
    await checkStoredSource(tx, source, false, reviewNeedsInfo);
    if ((await tx.select().from(catalogPlugin).where(eq(catalogPlugin.id, source.id)).limit(1)).length)
      throw new Error("永久 ID 已存在，请核对草稿或历史记录：" + source.id);
  });
}

/** Persist the negative decision without creating a plugin or publishing a release. */
export async function rejectAdmission(source: AdmissionSource, reason: string, actor: { id: string; username: string }) {
  return catalogDatabase().transaction(async tx => {
    if (!await tryCatalogTransactionLock(tx)) throw new Error("目录正在发布，请重试");
    const baseline = await activeBaseline(tx);
    if (!baseline) throw new Error("缺少生效发布基线");
    checkAdmissionBaseline(baseline.pkg, source, true);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogErasureLockKey})`);
    await tx.execute(sql`select pg_advisory_xact_lock(${candidateLockKey})`);
    const { existing, candidateId, identity, identityKey, packages } = await checkStoredSource(tx, source, true, true);
    if ((await tx.select().from(catalogPlugin).where(eq(catalogPlugin.id, source.id)).limit(1)).length)
      throw new Error("永久 ID 已存在：" + source.id);
    if (!existing) await tx.insert(catalogCandidate).values({ candidateId, identity, identityKey, npmPackages: packages,
      origins: [{ source: "submission", sourceUrl: identity.repositoryUrl, query: null,
        npmPackage: source.mapping.npm.name, discoveredAt: new Date().toISOString() }] });
    const [last] = await tx.select({ version: catalogReview.version }).from(catalogReview)
      .where(eq(catalogReview.candidateId, candidateId)).orderBy(desc(catalogReview.version)).limit(1);
    const version = Math.max(existing?.version ?? 1, (last?.version ?? 0) + 1);
    await tx.insert(catalogReview).values({ candidateId, version, status: "rejected", reason,
      actorType: "admin", actorId: actor.id, actorName: actor.username });
    await tx.update(catalogCandidate).set({ status: "rejected", version: version + 1, updatedAt: new Date() })
      .where(eq(catalogCandidate.candidateId, candidateId));
    await recordAudit({ actor: { type: "admin", id: actor.id, name: actor.username }, action: "candidate.review",
      targetType: "candidate", targetId: candidateId, reason, result: "success", detail: { decision: "rejected" } }, tx);
    return candidateId;
  });
}

/** Called under the release lock. Candidate, approval, revision and public version commit together. */
export async function stageAdmission(tx: CatalogTransaction, pkg: ReleaseInputPackage, item: Admission,
  actor: { id: string; username: string }, baselineReleaseId: string) {
  const { id, fields, mapping } = item;
  checkAdmissionBaseline(pkg, { id, mapping, names: [fields.name, ...fields.aliases] });
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogErasureLockKey})`);
  await tx.execute(sql`select pg_advisory_xact_lock(${candidateLockKey})`);
  const { existing, candidateId, identity, identityKey, packages } = await checkStoredSource(tx, item, true);
  const [plugin] = await tx.insert(catalogPlugin).values({ id }).onConflictDoNothing().returning();
  if (!plugin) throw new Error("永久 ID 已存在，请核对草稿或历史记录：" + id);
  if (!existing) await tx.insert(catalogCandidate).values({
    candidateId, identity, identityKey, npmPackages: packages, summary: fields.shortDescription,
    origins: [{ source: "submission", sourceUrl: mapping.repositoryUrl, query: null,
      npmPackage: mapping.npm.name, discoveredAt: new Date().toISOString() }],
  });
  const [review] = await tx.insert(catalogReview).values({
    candidateId, version: 1, status: "approved", targetPluginId: id, sourceMapping: mapping,
    reason: item.reason, actorType: "admin", actorId: actor.id, actorName: actor.username,
  }).returning();
  await tx.update(catalogCandidate).set({ identity, identityKey, status: "approved", version: 2, pluginId: id,
    npmPackages: [...new Set([...(existing?.npmPackages ?? []), ...packages])] }).where(eq(catalogCandidate.candidateId, candidateId));
  const [revision] = await tx.insert(catalogPluginRevision).values({
    pluginId: id, sourceCandidateId: candidateId, sourceReviewId: review.id, baselineReleaseId, state: "ready", fields, mapping,
    icon: item.icon ?? categoryFallbackIcon(fields.category), editorId: actor.id, editorName: actor.username,
  }).returning();
  return revision;
}

type InstallUnit = Pick<Editorial, "id" | "mapping" | "sourceDocUrl" | "install">;

/** The fixed documentation and the install target must identify this unit, including for older siblings. */
export function independentInstallEvidence({ id, mapping, sourceDocUrl, install }: InstallUnit) {
  const fail = () => { throw new Error("同仓库条目缺少可核实的独立安装依据：" + id); };
  if (!sourceDocUrl) return fail();
  const url = new URL(sourceDocUrl);
  const [repoOwner, repoName, blob, sha, ...path] = url.pathname.slice(1).split("/");
  const document = path.map(decodeURIComponent).join("/");
  if (url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash ||
      blob !== "blob" || !/^[a-f0-9]{40}$/.test(sha) ||
      mapping.repositoryUrl.toLowerCase() !== `https://github.com/${repoOwner}/${repoName}`.toLowerCase() ||
      !mappedFiles(mapping).includes(document) || !/\.md$/i.test(document) ||
      (mapping.subpath && !document.startsWith(mapping.subpath + "/"))) return fail();

  const npmPackage = mapping.npm.state === "confirmed" ? mapping.npm.name : null;
  const command = install?.command;
  if (!command && npmPackage) return { source: sourceDocUrl, evidence: id + "：npm " + npmPackage };
  const match = /^(?:dsh|npx @deepseek-ai\/dsh@[\w.-]+) plugin (?:--profile [\w-]+ )?add (?:-w )?(\S+)(?: --profile [\w-]+)?$/.exec(command ?? "");
  if (!match) return fail();
  const target = match[1];
  const registry = npmPackage && (target === npmPackage || (target.startsWith(npmPackage + "@") &&
    /^[a-zA-Z0-9.^~_-]+$/.test(target.slice(npmPackage.length + 1))));
  const sourceDirectory = mapping.subpath && target.replace(/^link:/, "") === "./" + mapping.subpath &&
    mapping.files.includes("package.json") && mapping.files.some(file => /\.ya?ml$/i.test(file));
  if (!registry && !sourceDirectory) return fail();
  return { source: sourceDocUrl, evidence: id + "：" + command };
}

/** Extend a verified independent group, or establish one from individually documented installation units. */
export async function stageAdmissionGroup(tx: CatalogTransaction, pkg: ReleaseInputPackage, item: Admission, baselineId: string) {
  const siblings = baselineEditorial(pkg).filter(e => e.publicationStatus === "published" && sameRepo(e.mapping, item.mapping));
  if (!siblings.length) return null;
  const ids = new Set(siblings.map(e => e.id));
  const related = directoryGroups.parse(pkg.groups).filter(g => g.memberIds.some(id => ids.has(id)) || (g.parentPluginId && ids.has(g.parentPluginId)));
  const group = related[0];
  if (related.length > 1 || (group && (group.publicationMode !== "independent" || group.kind !== "repository")))
    throw new Error("已有分组的安装关系需复核：" + related.map(g => g.id).join("、"));
  const previousMembers = new Set(group?.memberIds);
  const newSiblings = siblings.filter(e => !previousMembers.has(e.id));
  const units = [...newSiblings, { ...item.fields, id: item.id, mapping: item.mapping }].map(independentInstallEvidence);
  const groupId = group?.id ?? "repo-" + item.mapping.repoId;
  const sources = [...new Set([...(group?.sources ?? []), ...units.map(unit => unit.source)])];
  const fields = {
    id: groupId, name: group?.name ?? item.mapping.repositoryUrl.split("/").slice(-2).join("/"), kind: "repository",
    publicationMode: "independent", memberIds: [...new Set([...(group?.memberIds ?? []), ...ids, item.id])],
    sources, installationEvidence: [group?.installationEvidence, ...units.map(unit => unit.evidence)].filter(Boolean).join("\n"),
    reason: group?.reason ?? "作者仓库提供分别安装的插件包，安装依据见固定提交。",
  };
  if (!group && directoryGroups.parse(pkg.groups).some(g => g.id === groupId)) throw new Error("分组 ID 已被使用：" + groupId);
  const [revision] = await tx.insert(catalogGroupRevision).values({ groupId, baselineReleaseId: baselineId, state: "ready", fields })
    .onConflictDoNothing().returning();
  if (!revision) throw new Error("此仓库的分组已有待处理草稿：" + groupId);
  return revision;
}
