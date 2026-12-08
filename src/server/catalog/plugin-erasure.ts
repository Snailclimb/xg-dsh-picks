import { and, asc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { directoryGroups, type Observations } from "../../../scripts/data/schema";
import { githubRepositoryOwner } from "../../data/plugin-icons";
import type { AdminIdentity } from "../admin/auth";
import { recordAudit } from "../admin/audit";
import { assertActorLive, lockRoleGuard } from "../admin/guard";
import { AdminError } from "../admin/http";
import { consumeSensitiveAttempt, releaseLoginAttempt } from "../admin/rate-limit";
import { verifyActorPassword } from "../admin/staff-admin";
import { catalogDatabase, type CatalogTransaction } from "./db";
import { idempotent, requireIdempotencyKey } from "./idempotency";
import { tryCatalogTransactionLock } from "./lock";
import { projectRelease } from "./projection";
import { groupEditsForQuickUnpublish } from "./quick-publish-groups";
import { candidateLockKey } from "./config";
import { catalogErasureLockKey, erasedDigest, erasedCandidateDigests } from "./erased-identities";
import { canonicalJson } from "../preview-version";
import { createHash } from "node:crypto";
import { failRelease } from "./releases";
import {
  adminIdempotency, catalogCandidate, catalogErasedIdentity, catalogGroupRevision, catalogLogoAsset, catalogObservation,
  catalogPlugin, catalogPluginRevision, catalogRelease, catalogReview, type ReleaseInputPackage,
} from "./schema";
import { baselineEditorial, releaseState } from "./store";

const without = <T>(rows: Record<string, T> | undefined, keys: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(rows ?? {}).filter(([key]) => !keys.has(key)));

export function eraseReleasePlugins(pkg: ReleaseInputPackage, erased: ReadonlySet<string>, candidates: ReadonlySet<string>, revisions: ReadonlySet<string>) {
  const editorial = baselineEditorial(pkg);
  const remaining = editorial.filter(entry => !erased.has(entry.id));
  const groupEdits = new Map(groupEditsForQuickUnpublish(pkg.groups, [...erased]).map(edit => [edit.id, edit]));
  const groups = directoryGroups.parse(pkg.groups).flatMap(group => {
    const edit = groupEdits.get(group.id);
    return edit ? "deleted" in edit ? [] : [edit] : [group];
  });
  const reviews = pkg.reviews.filter(review => !candidates.has(review.candidateId) && !erased.has(review.pluginId ?? ""));
  const affected = pkg.affectedPluginIds.filter(id => !erased.has(id));
  const pluginRevisionIds = pkg.selected.pluginRevisionIds.filter(id => !revisions.has(id));
  if (remaining.length === editorial.length && !groupEdits.size && reviews.length === pkg.reviews.length &&
      affected.length === pkg.affectedPluginIds.length && pluginRevisionIds.length === pkg.selected.pluginRevisionIds.length) return null;
  const keptOwners = new Set(remaining.map(entry => githubRepositoryOwner(entry.mapping.repositoryUrl)?.toLowerCase()));
  const owners = new Set(editorial.flatMap(entry => {
    const owner = githubRepositoryOwner(entry.mapping.repositoryUrl)?.toLowerCase();
    return erased.has(entry.id) && owner && !keptOwners.has(owner) ? [owner] : [];
  }));
  const observation = { ...pkg.observation, snapshot: scrubObservation(pkg.observation.snapshot, erased, owners) };
  const scrubbed: ReleaseInputPackage = {
    ...pkg, editorial: remaining, groups, reviews, observation,
    ...(pkg.authorAvatars ? { authorAvatars: without(pkg.authorAvatars, owners) } : {}),
    selected: { ...pkg.selected, pluginRevisionIds }, affectedPluginIds: affected,
    icons: { iconByPlugin: without(pkg.icons.iconByPlugin, erased), authorLogos: without(pkg.icons.authorLogos, erased) },
  };
  const result = projectRelease({ baseline: scrubbed, revisions: [], groupRevisions: [], reviewRows: [], candidateIdentities: {},
    logoAssets: {}, observation: observation.snapshot, generatedAt: pkg.generatedAt });
  if (!result.catalog || !result.fingerprint || result.blockers.length) throw new AdminError(422, "VALIDATION_FAILED", undefined, result.blockers);
  return {
    ...scrubbed, editorial: result.editorial, reviews: result.reviews, groups: result.groups, icons: result.manifest,
    assets: result.assets, publicPluginsJson: JSON.stringify(result.catalog.plugins), dataFingerprint: result.fingerprint,
  };
}

function scrubObservation(snapshot: Observations, ids: ReadonlySet<string>, owners: ReadonlySet<string>): Observations {
  return { ...snapshot, plugins: without(snapshot.plugins, ids),
    ...(snapshot.authorAvatars ? { authorAvatars: without(snapshot.authorAvatars, owners) } : {}),
    ...(snapshot.candidateAvatars ? { candidateAvatars: without(snapshot.candidateAvatars, owners) } : {}) };
}

async function eraseObservationReferences(tx: CatalogTransaction, ids: ReadonlySet<string>, owners: ReadonlySet<string>) {
  const pluginKeys = sql`array[${sql.join([...ids].map(id => sql`${id}`), sql`, `)}]::text[]`;
  const ownerKeys = sql`array[${sql.join([...owners].map(owner => sql`${owner}`), sql`, `)}]::text[]`;
  const matches = sql`(${catalogObservation.snapshot}->'plugins') ?| ${pluginKeys}
    or (${catalogObservation.snapshot}->'authorAvatars') ?| ${ownerKeys}
    or (${catalogObservation.snapshot}->'candidateAvatars') ?| ${ownerKeys}`;
  // Snapshot JSON can contain images. Bound the amount fetched into Node at once.
  const batchSize = 16;
  let afterId: string | undefined;
  for (;;) {
    const rows = await tx.select({ id: catalogObservation.id, snapshot: catalogObservation.snapshot }).from(catalogObservation)
      .where(and(matches, afterId ? gt(catalogObservation.id, afterId) : undefined))
      .orderBy(asc(catalogObservation.id)).limit(batchSize);
    for (const row of rows) {
      const snapshot = scrubObservation(row.snapshot, ids, owners);
      const fingerprint = createHash("sha256").update(JSON.stringify(canonicalJson(snapshot))).digest("hex");
      await tx.update(catalogObservation).set({ snapshot, fingerprint }).where(eq(catalogObservation.id, row.id));
    }
    if (rows.length < batchSize) return;
    afterId = rows[rows.length - 1].id;
  }
}

async function eraseCommunity(tx: CatalogTransaction, ids: string[], mappings: { repositoryUrl: string; subpath: string }[]) {
  const idsSql = sql`array[${sql.join(ids.map(id => sql`${id}`), sql`, `)}]::text[]`;
  // Keep the reply: prefix here to erase historical receipt and like keys as well.
  await tx.execute(sql`
    delete from community_notification_read where event_id in (
      select id from community_plugin_update where plugin_id = any(${idsSql})
      union all select prefix || c.id::text from community_comment c cross join (values ('comment:'), ('reply:')) p(prefix) where plugin_id = any(${idsSql})
      union all select 'like:' || c.id::text || ':' || l.user_id::text from community_comment c
        join community_like l on l.target = 'comment:' || c.id::text where c.plugin_id = any(${idsSql})
    )
  `);
  await tx.execute(sql`
    delete from community_like where target in (
      select 'plugin:' || unnest(${idsSql})
      union all select prefix || c.id::text from community_comment c cross join (values ('comment:'), ('reply:')) p(prefix) where plugin_id = any(${idsSql})
    )
  `);
  await tx.execute(sql`delete from community_comment where plugin_id = any(${idsSql})`);
  await tx.execute(sql`delete from community_rating where plugin_id = any(${idsSql})`);
  await tx.execute(sql`with removed as (
    delete from community_plugin_list_item where plugin_id = any(${idsSql}) returning list_id
  ) update community_plugin_list set revision = revision + 1 where id in (select list_id from removed)`);
  await tx.execute(sql`delete from community_favorite where plugin_id = any(${idsSql})`);
  await tx.execute(sql`delete from community_read where plugin_id = any(${idsSql})`);
  await tx.execute(sql`delete from community_plugin_update where plugin_id = any(${idsSql})`);
  await tx.execute(sql`
    delete from feedback where plugin_id = any(${idsSql})
      or id in (select feedback_id from community_contribution where plugin_id = any(${idsSql}))
      or (kind = 'submission' and exists (
        select 1 from jsonb_to_recordset(${JSON.stringify(mappings)}::jsonb) as m("repositoryUrl" text, subpath text)
        where lower(input->>'repositoryUrl') = lower(m."repositoryUrl") and coalesce(input->>'subpath','') = m.subpath
      ))
  `);
}

export async function erasePlugins(ids: string[], password: string, actor: AdminIdentity, key: string | null) {
  if (actor.role !== "admin") throw new AdminError(403, "FORBIDDEN");
  const idempotencyKey = requireIdempotencyKey(key);
  const rate = await consumeSensitiveAttempt("reauth", actor.id, "catalog-plugin-erasure");
  if (rate.retryAfter) throw new AdminError(429, "RATE_LIMITED", rate.retryAfter);
  let verified = false;
  try {
    return await catalogDatabase().transaction(async tx => {
      if (!await tryCatalogTransactionLock(tx)) throw new AdminError(409, "RELEASE_BUSY");
      await lockRoleGuard(tx, false);
      await assertActorLive(tx, actor);
      if (!await verifyActorPassword(tx, actor.id, password)) throw new AdminError(403, "REAUTH_FAILED");
      verified = true;
      return (await idempotent(tx, { actorId: actor.id, action: "plugin.erase", key: idempotencyKey }, { ids }, async () => {
        const state = await releaseState(tx);
        if (!state?.activeReleaseId || state.intent) throw new AdminError(409, state?.intent ? "RELEASE_BUSY" : "BASELINE_REQUIRED");
        await tx.execute(sql`select pg_advisory_xact_lock(${candidateLockKey}), pg_advisory_xact_lock(${catalogErasureLockKey})`);
        const plugins = await tx.select().from(catalogPlugin).where(inArray(catalogPlugin.id, ids)).for("update");
        if (plugins.length !== ids.length) throw new AdminError(404, "NOT_FOUND");
        const erased = new Set(ids);
        const savedRevisions = await tx.select().from(catalogPluginRevision).where(inArray(catalogPluginRevision.pluginId, ids));
        const releases = await tx.select().from(catalogRelease).for("update");
        const removed = releases.flatMap(release => baselineEditorial(release.inputPackage).filter(entry => erased.has(entry.id)));
        const allEditorial = releases.flatMap(release => baselineEditorial(release.inputPackage));
        const candidateIds = new Set([...removed.map(entry => entry.candidateId), ...savedRevisions.flatMap(row => row.sourceCandidateId ? [row.sourceCandidateId] : [])]);
        const related = await tx.select().from(catalogCandidate).where(or(inArray(catalogCandidate.candidateId, [...candidateIds]), inArray(catalogCandidate.pluginId, ids)));
        for (const row of related) candidateIds.add(row.candidateId);
        const remainingCandidates = new Set(allEditorial.filter(entry => !erased.has(entry.id)).map(entry => entry.candidateId));
        const sharedDraftCandidates = await tx.select({ id: catalogPluginRevision.sourceCandidateId }).from(catalogPluginRevision)
          .where(sql`${catalogPluginRevision.pluginId} not in (${sql.join(ids.map(id => sql`${id}`), sql`, `)}) and ${catalogPluginRevision.sourceCandidateId} is not null`);
        for (const id of [...remainingCandidates, ...sharedDraftCandidates.flatMap(row => row.id ? [row.id] : [])]) candidateIds.delete(id);
        const revisionIds = new Set(savedRevisions.map(row => row.id));
        const groupDrafts = await tx.select().from(catalogGroupRevision).for("update");
        for (const release of releases) {
          const pkg = eraseReleasePlugins(release.inputPackage, erased, candidateIds, revisionIds);
          if (!pkg) continue;
          if (release.status === "frozen") await failRelease(tx, release, "PLUGIN_ERASED", actor.username);
          await tx.update(catalogRelease).set({ inputPackage: pkg, affectedPluginIds: pkg.affectedPluginIds, dataFingerprint: pkg.dataFingerprint,
            buildDirectory: null, buildIdentity: { mode: "data", dataFingerprint: pkg.dataFingerprint } }).where(eq(catalogRelease.id, release.id));
        }
        for (const draft of groupDrafts) {
          if (draft.fields.deleted) continue;
          const [edit] = groupEditsForQuickUnpublish([draft.fields], ids);
          if (edit) await tx.update(catalogGroupRevision).set({ fields: edit, version: draft.version + 1 })
            .where(eq(catalogGroupRevision.id, draft.id));
        }
        const remainingOwners = new Set(allEditorial.filter(entry => !erased.has(entry.id)).map(entry => githubRepositoryOwner(entry.mapping.repositoryUrl)?.toLowerCase()));
        const removedOwners = new Set(removed.flatMap(entry => {
          const owner = githubRepositoryOwner(entry.mapping.repositoryUrl)?.toLowerCase();
          return owner && !remainingOwners.has(owner) ? [owner] : [];
        }));
        await eraseObservationReferences(tx, erased, removedOwners);
        const guards = [
          ...ids.map(id => erasedDigest("plugin", id)),
          ...[...candidateIds].map(id => erasedDigest("candidate", id)),
          ...related.flatMap(row => candidateIds.has(row.candidateId) ? erasedCandidateDigests(row.candidateId, row.identity, row.npmPackages) : []),
        ];
        await tx.insert(catalogErasedIdentity).values([...new Set(guards)].map(value => ({ digest: value }))).onConflictDoNothing();
        const mappings = [...removed.map(entry => entry.mapping), ...savedRevisions.map(row => row.mapping)].flatMap(mapping =>
          typeof mapping?.repositoryUrl === "string" ? [{ repositoryUrl: mapping.repositoryUrl, subpath: String(mapping.subpath ?? "") }] : []);
        const sharedMappings = new Set(allEditorial.filter(entry => !erased.has(entry.id)).map(entry =>
          entry.mapping.repositoryUrl.toLowerCase() + ":" + (entry.mapping.subpath ?? "")));
        await eraseCommunity(tx, ids, mappings.filter(mapping => !sharedMappings.has(mapping.repositoryUrl.toLowerCase() + ":" + mapping.subpath)));
        await tx.delete(catalogPlugin).where(inArray(catalogPlugin.id, ids));
        const dropReviews = await tx.select({ id: catalogReview.id }).from(catalogReview)
          .where(or(inArray(catalogReview.candidateId, [...candidateIds]), inArray(catalogReview.targetPluginId, ids)));
        // A retained draft may still refer to an earlier decision about this identity.
        if (dropReviews.length) await tx.update(catalogPluginRevision).set({ sourceReviewId: null })
          .where(inArray(catalogPluginRevision.sourceReviewId, dropReviews.map(row => row.id)));
        await tx.delete(catalogReview).where(inArray(catalogReview.id, dropReviews.map(row => row.id)));
        await tx.delete(catalogCandidate).where(inArray(catalogCandidate.candidateId, [...candidateIds]));
        const logos = savedRevisions.flatMap(row => row.icon?.kind === "logo" ? [row.icon.sha256] : []);
        if (logos.length) await tx.delete(catalogLogoAsset).where(sql`
          ${catalogLogoAsset.sha256} in (${sql.join(logos.map(sha => sql`${sha}`), sql`, `)})
          and not exists (select 1 from ${catalogPluginRevision} r where r.icon->>'sha256' = ${catalogLogoAsset.sha256})
        `);
        await tx.delete(adminIdempotency).where(sql`exists (
          select 1 from jsonb_path_query(${adminIdempotency.result}, '$.** ? (@.type() == "string")') as v
          where v #>> '{}' in (${sql.join([...ids, ...candidateIds, ...revisionIds].map(id => sql`${id}`), sql`, `)})
        )`);
        await recordAudit({ actor: { type: "admin", id: actor.id, name: actor.username }, action: "plugin.erase",
          targetType: "catalog", result: "success", detail: { count: ids.length } }, tx);
        return { count: ids.length };
      })).result;
    });
  } finally {
    if (verified) await releaseLoginAttempt(rate.keys).catch(() => undefined);
  }
}
