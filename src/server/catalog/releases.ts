import { stageAdmission, stageAdmissionGroup, type Admission } from "./admission";
import { canonicalJson } from "../preview-version";
import { publicationEligibilityProblems } from "../../../scripts/data/publication-eligibility";
import { archiveCatalogVersions } from "../community/plugin-updates";
import { compileCatalog } from "../../../scripts/data/catalog";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { editorialRecord, review as reviewSchema, type Identity } from "../../../scripts/data/schema";
import { collectAuthorAvatars } from "../../../scripts/data/avatar-collection";
import { githubRepositoryOwner } from "../../data/plugin-icon-shared";
import { releaseAvatarOverrides } from "./release-avatars";
import { recordAudit } from "../admin/audit";
import type { AdminIdentity } from "../admin/auth";
import { assertActorLive, lockAdminUser, lockRoleGuard } from "../admin/guard";
import { AdminError } from "../admin/http";
import { catalogDatabase, type CatalogTransaction } from "./db";
import { catalogDbEnabled, runtimeCatalogEnabled } from "./config";
import { materializePublicRelease } from "./public-release";
import { requireBaseline } from "./http";
import { idempotent, requireIdempotencyKey } from "./idempotency";
import { tryCatalogTransactionLock } from "./lock";
import { projectRelease, type ReviewRow } from "./projection";
import { baselineIcon } from "./icons";
import { editPublishedIntroduction, updateIntroductionDraft, type IntroductionFields } from "./introduction";
import { groupEditsForQuickUnpublish } from "./quick-publish-groups";
import {
  catalogCategoryRevision,
  catalogDiscoveryState,
  catalogGroupRevision,
  catalogObservation,
  catalogPlugin,
  catalogPluginRevision,
  catalogRelease,
  catalogReleaseState,
  catalogReview,
  type ReleaseInputPackage,
} from "./schema";
import { activeBaseline, baselineEditorial, candidateIdentities, logoAssetMap, releaseState } from "./store";

export function repoRoot() {
  return process.env.CATALOG_REPO_ROOT?.trim() || process.cwd();
}

export function verifyCommit(commit: string) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "commit", message: "必须是完整的 40 位提交 SHA" }]);
  try {
    execFileSync("git", ["cat-file", "-e", commit + "^{commit}"], { cwd: repoRoot(), stdio: "ignore" });
  } catch {
    throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "commit", message: "提交不在本仓库中" }]);
  }
  return commit;
}

const exportInput = z.strictObject({
  baselineReleaseId: z.string().max(120).optional(),
  // The release page confirms exact versions; freezing accepts nothing else.
  pluginRevisions: z.array(z.strictObject({ id: z.uuid(), version: z.number().int().positive() })).max(500),
  groupRevisions: z.array(z.strictObject({ id: z.uuid(), version: z.number().int().positive() })).max(200),
  categoryRevision: z.strictObject({ id: z.uuid(), version: z.number().int().positive() }).optional(),
  commit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  note: z.string().max(1000).optional(),
});

export type QuickPluginAction =
  | { action: "feature"; pluginIds: [string]; featured: boolean }
  | { action: "unpublish"; pluginIds: string[] }
  | { action: "introduction"; pluginIds: [string]; baselineReleaseId: string; draftVersion: number; fields: IntroductionFields };

export async function exportRelease(raw: unknown, actor: AdminIdentity, key: string | null, quick?: QuickPluginAction) {
  return writeRelease(raw, actor, key, quick);
}

export async function publishAdmission(item: Admission, username: string) {
  if (!catalogDbEnabled() || !runtimeCatalogEnabled()) throw new Error("正式收录要求编辑与公开目录均使用数据库");
  const admin = await authorizeCli(username);
  return writeRelease({ pluginRevisions: [], groupRevisions: [], note: "自动正式收录 " + item.id },
    { id: admin.id, username, role: "admin" }, randomUUID(), undefined, item);
}

async function writeRelease(raw: unknown, actor: AdminIdentity | Pick<AdminIdentity, "id" | "username" | "role">,
  key: string | null, quick?: QuickPluginAction, admission?: Admission) {
  if (actor.role !== "admin") throw new AdminError(403, "FORBIDDEN");
  const input = exportInput.parse(raw);
  const idempotencyKey = requireIdempotencyKey(key);
  const runtime = runtimeCatalogEnabled();
  if (quick && !runtime) throw new AdminError(409, "QUICK_PUBLISH_UNAVAILABLE");
  const current = await requireBaseline();
  const commit = runtime ? input.commit ?? current.release.sourceCommit : verifyCommit(input.commit ?? "");

  // Fetch draft owners before taking the publication transaction lock. The
  // successful bytes are frozen with the release after revision validation.
  const requestedIds = input.pluginRevisions.map(({ id }) => id);
  const requested = requestedIds.length ? await catalogDatabase().select({ mapping: catalogPluginRevision.mapping })
    .from(catalogPluginRevision).where(inArray(catalogPluginRevision.id, requestedIds)) : [];
  const preflightUrls = requested.flatMap(({ mapping }) => typeof mapping?.repositoryUrl === "string" ? [mapping.repositoryUrl] : []);
  if (admission) preflightUrls.push(admission.mapping.repositoryUrl);
  const [latest] = await catalogDatabase().select({ snapshot: catalogObservation.snapshot }).from(catalogObservation)
    .orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1);
  const avatarSnapshot = structuredClone(latest?.snapshot ?? current.pkg.observation.snapshot);
  avatarSnapshot.authorAvatars = { ...avatarSnapshot.authorAvatars, ...releaseAvatarOverrides(preflightUrls,
    avatarSnapshot.authorAvatars, current.pkg.observation.snapshot.authorAvatars, current.pkg.authorAvatars) };
  await collectAuthorAvatars(avatarSnapshot, preflightUrls);
  const refreshed = Object.fromEntries(preflightUrls.flatMap(url => {
    const owner = githubRepositoryOwner(url)?.toLowerCase();
    const avatar = owner && avatarSnapshot.authorAvatars?.[owner];
    return owner && avatar ? [[owner, avatar] as const] : [];
  }));

  return catalogDatabase().transaction(async (tx) => {
    if (!(await tryCatalogTransactionLock(tx))) throw new AdminError(409, "RELEASE_BUSY");
    const outcome = await idempotent(tx, { actorId: actor.id, action: "release.export", key: idempotencyKey }, { input: raw, ...(quick ? { quick } : {}) }, async () => {
      const baseline = await activeBaseline(tx);
      if (!baseline) throw new AdminError(409, "NO_BASELINE");
      if (input.baselineReleaseId && input.baselineReleaseId !== baseline.release.id) {
        throw new AdminError(409, "BASELINE_CHANGED", undefined, { current: baseline.release.id });
      }
      const pluginIds = input.pluginRevisions.map(({ id }) => id);
      const revisions = pluginIds.length
        ? await tx.select().from(catalogPluginRevision)
          .where(inArray(catalogPluginRevision.id, pluginIds)).for("update")
        : [];
      if (revisions.length !== new Set(pluginIds).size) throw new AdminError(404, "NOT_FOUND");
      if (new Set(revisions.map(({ pluginId }) => pluginId)).size !== revisions.length) {
        throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "pluginRevisions", message: "同一插件只能选择一个草稿" }]);
      }
      const expectedPlugins = new Map(input.pluginRevisions.map(({ id, version }) => [id, version]));
      for (const revision of revisions) {
        if (revision.state !== "ready") {
          throw new AdminError(409, "REVISION_NOT_READY", undefined, { pluginId: revision.pluginId, state: revision.state });
        }
        if (expectedPlugins.get(revision.id) !== revision.version) {
          throw new AdminError(409, "REVISION_CONFLICT", undefined, { pluginId: revision.pluginId, currentVersion: revision.version });
        }
      }
      if (admission) {
        await lockRoleGuard(tx, false);
        const live = await lockAdminUser(tx, actor.id);
        if (live?.role !== "admin" || live.status !== "active") throw new AdminError(403, "FORBIDDEN");
        revisions.push(await stageAdmission(tx, baseline.pkg, admission, actor, baseline.release.id));
      }
      const intro = quick?.action === "introduction" ? quick : null;
      let introChange: { entry: ReturnType<typeof editPublishedIntroduction>; draft: typeof catalogPluginRevision.$inferSelect | null } | null = null;
      if (quick) {
        await lockRoleGuard(tx, false);
        if (!("sessionId" in actor)) throw new AdminError(403, "FORBIDDEN");
        await assertActorLive(tx, actor);
        const entries = new Map(baselineEditorial(baseline.pkg).map(entry => [entry.id, entry]));
        if (intro) {
          const pluginId = intro.pluginIds[0];
          const entry = editPublishedIntroduction(entries.get(pluginId), intro.fields);
          await tx.select({ id: catalogPlugin.id }).from(catalogPlugin).where(eq(catalogPlugin.id, pluginId)).for("update");
          const [draft] = await tx.select().from(catalogPluginRevision).where(and(
            eq(catalogPluginRevision.pluginId, pluginId), inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"]),
          )).limit(1).for("update");
          if ((draft?.version ?? 0) !== intro.draftVersion) throw new AdminError(409, "REVISION_CONFLICT");
          if (draft?.state === "frozen") throw new AdminError(409, "REVISION_FROZEN");
          introChange = { entry, draft: draft ?? null };
        }
        for (const pluginId of intro ? [] : quick.pluginIds) {
          const entry = entries.get(pluginId);
          if (quick.action === "unpublish" && entry?.publicationStatus === "unpublished") continue;
          if (!entry || entry.publicationStatus !== "published") throw new AdminError(409, "NOT_RELEASED");
          const { id, candidateId, mapping, publicationStatus: _status, verification: _verification, ...fields } = entry;
          if (quick.action === "feature") {
            if (quick.featured) fields.featured ??= "editorial";
            else delete fields.featured;
          }
          const [revision] = await tx.insert(catalogPluginRevision).values({
            pluginId: id, sourceCandidateId: candidateId, baselineReleaseId: baseline.release.id,
            fields, mapping, icon: baselineIcon(baseline.pkg, id, entry.category),
            intent: quick.action === "unpublish" ? "unpublish" : "publish", state: "frozen",
            editorId: actor.id, editorName: actor.username,
          }).onConflictDoNothing().returning();
          if (!revision) throw new AdminError(409, "ACTIVE_DRAFT");
          revisions.push(revision);
        }
      }
      if (quick && !intro && !revisions.length) return {
        releaseId: baseline.release.id, baselineReleaseId: baseline.release.id,
        sourceCommit: baseline.release.sourceCommit, dataFingerprint: baseline.release.dataFingerprint,
        affectedPluginIds: [], command: "", counts: { plugins: 0, groups: 0, assets: 0 },
      };
      const groupIds = input.groupRevisions.map(({ id }) => id);
      const groupRevisions = groupIds.length
        ? await tx.select().from(catalogGroupRevision).where(inArray(catalogGroupRevision.id, groupIds)).for("update")
        : [];
      if (groupRevisions.length !== new Set(groupIds).size) throw new AdminError(404, "NOT_FOUND");
      const expectedGroups = new Map(input.groupRevisions.map(({ id, version }) => [id, version]));
      for (const revision of groupRevisions) {
        if (revision.state !== "ready") {
          throw new AdminError(409, "REVISION_NOT_READY", undefined, { groupId: revision.groupId, state: revision.state });
        }
        if (expectedGroups.get(revision.id) !== revision.version) {
          throw new AdminError(409, "REVISION_CONFLICT", undefined, { groupId: revision.groupId, currentVersion: revision.version });
        }
      }
      if (admission) {
        const group = await stageAdmissionGroup(tx, baseline.pkg, admission, baseline.release.id);
        if (group) groupRevisions.push(group);
      }
      if (quick?.action === "unpublish") {
        for (const fields of groupEditsForQuickUnpublish(baseline.pkg.groups, revisions.map(revision => revision.pluginId))) {
          const [revision] = await tx.insert(catalogGroupRevision).values({
            groupId: fields.id, baselineReleaseId: baseline.release.id, state: "frozen", fields,
          }).onConflictDoNothing().returning();
          if (!revision) throw new AdminError(409, "VALIDATION_FAILED", undefined, [{
            path: "group." + fields.id,
            message: "关联分组已有草稿，请先处理分组草稿，或将分组调整和下架一起发布。",
          }]);
          groupRevisions.push(revision);
        }
      }

      const [categoryDraft] = input.categoryRevision
        ? await tx.select().from(catalogCategoryRevision).where(eq(catalogCategoryRevision.id, input.categoryRevision.id)).for("update")
        : [];
      if (input.categoryRevision) {
        await lockRoleGuard(tx, false);
        if (!("sessionId" in actor)) throw new AdminError(403, "FORBIDDEN");
        await assertActorLive(tx, actor);
        if (!categoryDraft || categoryDraft.state !== "ready") throw new AdminError(409, "REVISION_NOT_READY");
        if (categoryDraft.version !== input.categoryRevision.version) throw new AdminError(409, "REVISION_CONFLICT");
      }

      const observationRows = quick ? [] : await tx.select().from(catalogObservation)
        .orderBy(desc(catalogObservation.capturedAt), desc(catalogObservation.id)).limit(1);
      const sourceObservation = observationRows[0]
        ? { id: observationRows[0].id, snapshot: observationRows[0].snapshot }
        : { id: baseline.pkg.observation.id, snapshot: baseline.pkg.observation.snapshot };
      if (admission) {
        const key = String(admission.mapping.repoId);
        const snapshot = structuredClone(sourceObservation.snapshot);
        const previous = snapshot.repositories[key]?.repository;
        if (previous && previous.fetchedAt > admission.repository.fetchedAt) throw new Error("仓库观测已更新，请重试");
        snapshot.repositories[key] = { ...snapshot.repositories[key], repository: admission.repository };
        const [saved] = await tx.insert(catalogObservation).values({
          runId: "admission-" + admission.id, snapshot, capturedAt: new Date(),
          fingerprint: createHash("sha256").update(JSON.stringify(canonicalJson(snapshot))).digest("hex"),
        }).returning({ id: catalogObservation.id });
        await tx.insert(catalogDiscoveryState).values({ id: true, observationId: saved.id, cursor: {}, revision: 1 })
          .onConflictDoUpdate({ target: catalogDiscoveryState.id,
            set: { observationId: saved.id, revision: sql`${catalogDiscoveryState.revision} + 1`, updatedAt: new Date() } });
        sourceObservation.id = saved.id;
        sourceObservation.snapshot = snapshot;
      }
      const releaseSnapshot = { ...sourceObservation.snapshot };
      delete releaseSnapshot.candidateAvatars;
      const observation = { ...sourceObservation, snapshot: releaseSnapshot };

      const candidateIds = quick ? [] : [...new Set(revisions.map(({ sourceCandidateId }) => sourceCandidateId).filter((value): value is string => !!value))];
      const reviewRows = candidateIds.length
        ? await tx.select().from(catalogReview).where(inArray(catalogReview.candidateId, candidateIds))
          .orderBy(desc(catalogReview.version))
        : [];
      const identities = await candidateIdentities(candidateIds);
      const logoShas = revisions
        .map(({ icon }) => icon && icon.kind === "logo" ? icon.sha256 : null)
        .filter((value): value is string => !!value);
      const logoAssets = await logoAssetMap(logoShas);

      const generatedAt = new Date().toISOString();
      const projection = projectRelease({
        baseline: introChange ? {
          ...baseline.pkg,
          editorial: baselineEditorial(baseline.pkg).map(entry => entry.id === introChange.entry.id ? introChange.entry : entry),
        } : baseline.pkg,
        revisions,
        groupRevisions,
        categoryDraft: categoryDraft?.definitions,
        reviewRows: reviewRows.map((row): ReviewRow => ({
          candidateId: row.candidateId,
          version: row.version,
          status: row.status,
          targetPluginId: row.targetPluginId,
          sourceMapping: row.sourceMapping,
          reason: row.reason,
        })),
        candidateIdentities: identities,
        logoAssets,
        observation: observation.snapshot,
        generatedAt,
      });
      if (introChange && !projection.affectedPluginIds.includes(introChange.entry.id)) {
        projection.affectedPluginIds.push(introChange.entry.id);
      }
      projection.blockers.push(...publicationEligibilityProblems(projection.editorial, observation.snapshot));
      if (projection.blockers.length || !projection.fingerprint || !projection.catalog) {
        throw new AdminError(422, "VALIDATION_FAILED", undefined, projection.blockers.length
          ? projection.blockers
          : [{ path: "release", message: "无法计算发布指纹" }]);
      }

      if (projection.categories && !runtime) {
        try {
          execFileSync("git", ["cat-file", "-e", commit + ":src/data/generated/categories.json"], { cwd: repoRoot(), stdio: "ignore" });
        } catch {
          throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "commit", message: "请选择包含分类管理代码的提交" }]);
        }
      }

      const releaseId = "rel-" + generatedAt.replace(/[:.]/g, "-").toLowerCase() + "-" + randomUUID().slice(0, 8);
      const frozenAvatars = releaseAvatarOverrides(
        projection.editorial.filter(e => e.publicationStatus === "published").map(e => e.mapping.repositoryUrl),
        observation.snapshot.authorAvatars, baseline.pkg.observation.snapshot.authorAvatars,
        baseline.pkg.authorAvatars, refreshed,
      );
      const admissionOwner = admission && githubRepositoryOwner(admission.mapping.repositoryUrl)?.toLowerCase();
      const admissionAvatar = admissionOwner && (frozenAvatars[admissionOwner] ?? observation.snapshot.authorAvatars?.[admissionOwner]);
      const admissionLogo = admission && projection.manifest.authorLogos[admission.id];
      if (admission && !admissionLogo && !admissionAvatar) throw new Error("未能取得项目图标或作者头像，请核对后重试");
      const pkg: ReleaseInputPackage = {
        schemaVersion: 1,
        baselineReleaseId: baseline.release.id,
        generatedAt,
        sourceCommit: commit,
        editorial: projection.editorial,
        reviews: projection.reviews,
        groups: projection.groups,
        categories: projection.categories,
        icons: projection.manifest,
        assets: projection.assets,
        observation,
        authorAvatars: frozenAvatars,
        selected: {
          pluginRevisionIds: revisions.map(({ id }) => id),
          groupRevisionIds: groupRevisions.map(({ id }) => id),
          categoryRevisionId: categoryDraft?.id,
        },
        ...(quick ? { quickAction: quick.action } : {}),
        ...(runtime ? { publicPluginsJson: JSON.stringify(projection.catalog.plugins) } : {}),
        affectedPluginIds: projection.affectedPluginIds,
        dataFingerprint: projection.fingerprint,
      };

      for (const revision of revisions) {
        await tx.update(catalogPluginRevision).set({ state: "frozen", updatedAt: new Date() })
          .where(and(eq(catalogPluginRevision.id, revision.id), eq(catalogPluginRevision.version, revision.version)));
      }
      for (const revision of groupRevisions) {
        await tx.update(catalogGroupRevision).set({ state: "frozen", updatedAt: new Date() })
          .where(and(eq(catalogGroupRevision.id, revision.id), eq(catalogGroupRevision.version, revision.version)));
      }
      if (categoryDraft) await tx.update(catalogCategoryRevision).set({ state: "frozen" })
        .where(eq(catalogCategoryRevision.id, categoryDraft.id));

      const [frozen] = await tx.insert(catalogRelease).values({
        id: releaseId,
        schemaVersion: 1,
        baselineReleaseId: baseline.release.id,
        sourceCommit: commit,
        dataFingerprint: projection.fingerprint,
        inputPackage: pkg,
        affectedPluginIds: projection.affectedPluginIds,
        status: "frozen",
        note: input.note ?? null,
        operatorId: actor.id,
        operatorName: actor.username,
      }).returning();
      await recordAudit({
        actor: { type: "admin", id: actor.id, name: actor.username },
        action: "release.export",
        targetType: "release",
        targetId: releaseId,
        result: "success",
        reason: input.note?.slice(0, 500) ?? null,
        detail: {
          baseline: baseline.release.id,
          fingerprint: projection.fingerprint,
          plugins: projection.affectedPluginIds,
          revisions: revisions.length,
          groups: groupRevisions.length,
          ...(quick ? { quickAction: quick.action } : {}),
        },
      }, tx);

      if (quick || admission) await activateDataRelease(tx, frozen, actor.username, actor.id);

      let introDraft: { state: "editing" | "ready"; version: number } | null = null;
      if (intro && introChange?.draft) {
        const draft = introChange.draft;
        const published = projection.editorial.find(entry => entry.id === introChange.entry.id)!;
        const updated = updateIntroductionDraft(draft, published, baselineIcon(baseline.pkg, published.id, published.category), intro.fields);
        const version = draft.version + 1;
        await tx.update(catalogPluginRevision).set({
          fields: updated.fields, version, state: updated.unchanged ? "superseded" : draft.state,
          baselineReleaseId: draft.baselineReleaseId === baseline.release.id ? releaseId : draft.baselineReleaseId,
          updatedAt: new Date(),
        }).where(eq(catalogPluginRevision.id, draft.id));
        if (!updated.unchanged && (draft.state === "editing" || draft.state === "ready")) introDraft = { state: draft.state, version };
      }

      return {
        releaseId,
        ...(intro ? { introDraft } : {}),
        ...(admissionLogo ? { iconSource: { kind: "project-logo" as const, url: admissionLogo.sourceUrl } }
          : admissionAvatar ? { iconSource: { kind: "author-avatar" as const, url: admissionAvatar.sourceUrl } } : {}),
        baselineReleaseId: baseline.release.id,
        sourceCommit: commit,
        dataFingerprint: projection.fingerprint,
        affectedPluginIds: projection.affectedPluginIds,
        counts: { plugins: projection.editorial.length, groups: projection.groups.length, assets: Object.keys(projection.assets).length },
        command: "npm run catalog:release -- publish --release " + releaseId +
          (runtime ? "" : " --commit " + commit + " --port 3224 --state-root .cache/catalog/stage2") + " --as " + actor.username,
      };
    });
    return outcome.result;
  });
}

async function adminByUsername(username: string) {
  const result = await catalogDatabase().execute<{ id: string; role: string; status: string }>(sql`
    select id, role, status from admin_auth."user" where username = ${username.toLowerCase()} limit 1
  `);
  return result.rows[0] ?? null;
}

export async function authorizeCli(operatorName: string, release?: typeof catalogRelease.$inferSelect) {
  const admin = await adminByUsername(operatorName);
  if (!admin || admin.role !== "admin" || admin.status !== "active") throw new Error("ADMIN_AUTHORIZATION_FAILED");
  if (release) {
    if (release.operatorId && release.operatorId !== admin.id) throw new Error("ADMIN_AUTHORIZATION_FAILED");
    const state = await releaseState();
    if (!state || state.activeReleaseId !== release.baselineReleaseId) throw new Error("BASELINE_CHANGED");
    if (release.status === "succeeded") throw new Error("RELEASE_ALREADY_ACTIVE");
  }
  return admin;
}

export async function loadRelease(id: string) {
  const rows = await catalogDatabase().select().from(catalogRelease).where(eq(catalogRelease.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function setIntent(releaseId: string, action: "publish" | "rollback" | "baseline") {
  await catalogDatabase().update(catalogReleaseState).set({
    intent: { releaseId, action, startedAt: new Date().toISOString() },
    updatedAt: new Date(),
  });
}

function assertReleaseEligibility(pkg: ReleaseInputPackage) {
  const problems = publicationEligibilityProblems(editorialRecord.array().parse(pkg.editorial), pkg.observation.snapshot);
  if (problems.length) throw new AdminError(422, "VALIDATION_FAILED", undefined, problems);
}

type Release = typeof catalogRelease.$inferSelect;
type SuccessInput = {
  releaseId: string;
  buildDirectory: string | null;
  identity: Record<string, unknown>;
  previousReleaseId: string | null;
  actorName: string;
  actorId?: string;
  action: "publish" | "baseline";
};

export async function markSucceeded(input: SuccessInput) {
  return catalogDatabase().transaction(async tx => {
    const [release] = await tx.select().from(catalogRelease).where(eq(catalogRelease.id, input.releaseId)).for("update");
    if (!release) throw new Error("RELEASE_NOT_FOUND");
    const pkg = release.inputPackage;
    const { plugins } = compileCatalog(editorialRecord.array().parse(pkg.editorial), pkg.reviews, pkg.observation.snapshot, pkg.generatedAt);
    return activateRelease(tx, release, { ...input, plugins });
  });
}

async function activateRelease(tx: CatalogTransaction, release: Release, input: SuccessInput & {
  plugins: ReturnType<typeof compileCatalog>["plugins"];
}) {
  assertReleaseEligibility(release.inputPackage);
  const state = (await tx.select().from(catalogReleaseState).limit(1))[0];
  const previous = input.action === "baseline" ? null : state?.activeReleaseId ?? input.previousReleaseId;
  // Archive every successfully activated npm version, even when no subscriber visits the site.
  const pkg = release.inputPackage;
  await archiveCatalogVersions(input.plugins, tx);
  await tx.update(catalogRelease).set({
    status: "succeeded",
    buildDirectory: input.buildDirectory,
    buildIdentity: input.identity,
    finishedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(catalogRelease.id, input.releaseId));
  await tx.update(catalogReleaseState).set({
    activeReleaseId: input.releaseId,
    previousReleaseId: previous && previous !== input.releaseId ? previous : null,
    intent: null,
    updatedAt: new Date(),
  });
  for (const id of pkg.selected.pluginRevisionIds) {
    const revision = (await tx.select().from(catalogPluginRevision).where(eq(catalogPluginRevision.id, id)).limit(1))[0];
    if (!revision) continue;
    await tx.update(catalogPluginRevision).set({ state: "superseded", updatedAt: new Date() })
      .where(and(eq(catalogPluginRevision.pluginId, revision.pluginId), eq(catalogPluginRevision.state, "published")));
    await tx.update(catalogPluginRevision).set({ state: "published", publishedReleaseId: input.releaseId, updatedAt: new Date() })
      .where(eq(catalogPluginRevision.id, id));
  }
  for (const id of pkg.selected.groupRevisionIds) {
    const revision = (await tx.select().from(catalogGroupRevision).where(eq(catalogGroupRevision.id, id)).limit(1))[0];
    if (!revision) continue;
    await tx.update(catalogGroupRevision).set({ state: "superseded", updatedAt: new Date() })
      .where(and(eq(catalogGroupRevision.groupId, revision.groupId), eq(catalogGroupRevision.state, "published")));
    await tx.update(catalogGroupRevision).set({ state: "published", publishedReleaseId: input.releaseId, updatedAt: new Date() })
      .where(eq(catalogGroupRevision.id, id));
  }
  if (pkg.selected.categoryRevisionId) {
    await tx.update(catalogCategoryRevision).set({ state: "superseded" }).where(eq(catalogCategoryRevision.state, "published"));
    await tx.update(catalogCategoryRevision).set({ state: "published", publishedReleaseId: input.releaseId })
      .where(eq(catalogCategoryRevision.id, pkg.selected.categoryRevisionId));
  }
  await invalidateStaleReleases(tx, input.releaseId, input.actorName);
  await recordAudit({
    actor: { type: input.actorId ? "admin" : "cli", id: input.actorId, name: input.actorName },
    action: input.action === "baseline" ? "release.baseline" : "release.publish",
    targetType: "release",
    targetId: input.releaseId,
    result: "success",
    detail: { previous, fingerprint: release.dataFingerprint, buildDirectory: input.buildDirectory },
  }, tx);
  return { activeReleaseId: input.releaseId, previousReleaseId: previous };
}

async function activateDataRelease(tx: CatalogTransaction, release: Release, actorName: string, actorId?: string) {
  const state = await releaseState(tx);
  if (state?.intent) throw new AdminError(409, "RELEASE_BUSY");
  if (state?.activeReleaseId === release.id && release.status === "succeeded") return { activeReleaseId: release.id };
  if (release.status !== "frozen") throw new AdminError(409, "RELEASE_NOT_FROZEN");
  if ((state?.activeReleaseId ?? null) !== release.baselineReleaseId) throw new AdminError(409, "BASELINE_CHANGED");
  let plugins: ReturnType<typeof materializePublicRelease>["plugins"];
  try { ({ plugins } = materializePublicRelease(release.inputPackage, release.dataFingerprint)); }
  catch { throw new AdminError(422, "RELEASE_DATA_INVALID"); }
  return activateRelease(tx, release, {
    releaseId: release.id, buildDirectory: null, identity: { mode: "data", dataFingerprint: release.dataFingerprint },
    previousReleaseId: state?.activeReleaseId ?? null, actorName, actorId, plugins,
    action: release.baselineReleaseId ? "publish" : "baseline",
  });
}

export async function publishDataRelease(releaseId: string, actor: string | AdminIdentity, commit?: string) {
  const outcome = await catalogDatabase().transaction(async tx => {
    if (!await tryCatalogTransactionLock(tx)) throw new AdminError(409, "RELEASE_BUSY");
    const [release] = await tx.select().from(catalogRelease).where(eq(catalogRelease.id, releaseId)).for("update");
    if (!release) throw new AdminError(404, "NOT_FOUND");
    if (commit && release.sourceCommit !== commit) throw new AdminError(409, "COMMIT_MISMATCH");
    const name = typeof actor === "string" ? actor : actor.username;
    let operatorId: string;
    if (typeof actor === "string") {
      operatorId = (await authorizeCli(actor)).id;
    } else {
      await lockRoleGuard(tx, false);
      await assertActorLive(tx, actor);
      operatorId = actor.id;
    }
    if (release.operatorId && release.operatorId !== operatorId) throw new AdminError(403, "FORBIDDEN");
    try {
      return { release: await activateDataRelease(tx, release, name, typeof actor === "string" ? undefined : actor.id) };
    } catch (error) {
      if (!(error instanceof AdminError) || error.code !== "RELEASE_DATA_INVALID") throw error;
      await failRelease(tx, release, error.code, name);
      return { error };
    }
  });
  if (outcome.error) throw outcome.error;
  return outcome.release;
}

export async function failRelease(tx: CatalogTransaction, release: typeof catalogRelease.$inferSelect, reason: string, actorName: string) {
  await tx.update(catalogRelease).set({ status: "failed", updatedAt: new Date(), finishedAt: new Date() })
    .where(eq(catalogRelease.id, release.id));
  const selected = release.inputPackage.selected;
  for (const id of selected.pluginRevisionIds) {
    await tx.update(catalogPluginRevision).set({ state: release.inputPackage.quickAction ? "superseded" : "ready", updatedAt: new Date() })
      .where(and(eq(catalogPluginRevision.id, id), eq(catalogPluginRevision.state, "frozen")));
  }
  for (const id of selected.groupRevisionIds) {
    await tx.update(catalogGroupRevision).set({ state: release.inputPackage.quickAction ? "superseded" : "ready", updatedAt: new Date() })
      .where(and(eq(catalogGroupRevision.id, id), eq(catalogGroupRevision.state, "frozen")));
  }
  if (selected.categoryRevisionId) await tx.update(catalogCategoryRevision).set({ state: "ready" })
    .where(and(eq(catalogCategoryRevision.id, selected.categoryRevisionId), eq(catalogCategoryRevision.state, "frozen")));
  await recordAudit({
    actor: { type: "cli", name: actorName },
    action: "release.publish",
    targetType: "release",
    targetId: release.id,
    result: "failure",
    reason: reason.slice(0, 500),
  }, tx);
}

async function invalidateStaleReleases(tx: CatalogTransaction, activeId: string, actorName: string) {
  const releases = await tx.select().from(catalogRelease).where(and(
    eq(catalogRelease.status, "frozen"),
    sql`${catalogRelease.baselineReleaseId} is distinct from ${activeId}`,
    sql`${catalogRelease.baselineReleaseId} is not null`,
  )).for("update");
  for (const release of releases) await failRelease(tx, release, "BASELINE_CHANGED", actorName);
}

export async function markFailed(releaseId: string, reason: string, actorName: string) {
  await catalogDatabase().transaction(async tx => {
    const [release] = await tx.select().from(catalogRelease).where(eq(catalogRelease.id, releaseId)).limit(1).for("update");
    if (release) await failRelease(tx, release, reason, actorName);
  });
}

type RollbackInput = {
  toReleaseId: string;
  fromReleaseId: string | null;
  actorName: string;
  reason: string;
};

export async function markRolledBack(input: RollbackInput) {
  await catalogDatabase().transaction(tx => rollBackVersion(tx, input));
}

async function rollBackVersion(tx: CatalogTransaction, input: RollbackInput) {
  const [target] = await tx.select().from(catalogRelease).where(eq(catalogRelease.id, input.toReleaseId));
  if (!target) throw new AdminError(404, "NOT_FOUND");
  assertReleaseEligibility(target.inputPackage);
  await tx.update(catalogReleaseState).set({
    activeReleaseId: input.toReleaseId,
    previousReleaseId: input.fromReleaseId && input.fromReleaseId !== input.toReleaseId ? input.fromReleaseId : null,
    intent: null,
    updatedAt: new Date(),
  });
  await invalidateStaleReleases(tx, input.toReleaseId, input.actorName);
  await recordAudit({
    actor: { type: "cli", name: input.actorName },
    action: "release.rollback",
    targetType: "release",
    targetId: input.toReleaseId,
    result: "success",
    reason: input.reason.slice(0, 500),
    detail: { from: input.fromReleaseId },
  }, tx);
}

export async function rollbackDataRelease(actorName: string, reason: string, to?: string) {
  return catalogDatabase().transaction(async tx => {
    if (!await tryCatalogTransactionLock(tx)) throw new AdminError(409, "RELEASE_BUSY");
    await authorizeCli(actorName);
    const state = await releaseState(tx);
    if (state?.intent) throw new AdminError(409, "RELEASE_BUSY");
    const id = to ?? state?.previousReleaseId;
    if (!id) throw new AdminError(409, "NO_PREVIOUS_RELEASE");
    if (id === state?.activeReleaseId) throw new AdminError(409, "ALREADY_ACTIVE");
    const [release] = await tx.select().from(catalogRelease).where(and(eq(catalogRelease.id, id), eq(catalogRelease.status, "succeeded")));
    if (!release) throw new AdminError(404, "NOT_FOUND");
    assertReleaseEligibility(release.inputPackage);
    materializePublicRelease(release.inputPackage, release.dataFingerprint);
    await rollBackVersion(tx, { toReleaseId: id, fromReleaseId: state?.activeReleaseId ?? null, actorName, reason });
    return { action: "rollback", releaseId: id, fromReleaseId: state?.activeReleaseId };
  });
}

export async function clearIntent() {
  await catalogDatabase().update(catalogReleaseState).set({ intent: null, updatedAt: new Date() });
}

export async function releasePackage(id: string) {
  const release = await loadRelease(id);
  return release;
}

export function releaseEntryCounts(release: typeof catalogRelease.$inferSelect) {
  return {
    editorial: (release.inputPackage.editorial as unknown[]).length,
    reviews: release.inputPackage.reviews.length,
    groups: release.inputPackage.groups.length,
  };
}

export { editorialRecord, reviewSchema, type Identity };
export { releaseState } from "./store";
