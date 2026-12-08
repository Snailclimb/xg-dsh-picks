import { resolveCategory } from "../../data/category-ids";
import { currentCategoryDraft } from "./category-drafts";
import { registryFromPackage } from "./category-validation";
import { checkPublicationGranularity } from "../../../scripts/data/publication-granularity";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { type Editorial } from "../../../scripts/data/schema";
import { isPluginIconKey, type PluginIconKey } from "../../data/plugin-icons";
import { recordAudit } from "../admin/audit";
import type { AdminIdentity } from "../admin/auth";
import { AdminError } from "../admin/http";
import { requireBaseline } from "./http";
import { catalogDatabase, type CatalogTransaction } from "./db";
import { catalogErasureLockKey, erasedDigest } from "./erased-identities";
import { baselineIcon } from "./icons";
import { catalogErasedIdentity, catalogGroupRevision, catalogLogoAsset, catalogPlugin, catalogPluginRevision } from "./schema";
import { activeBaseline, baselineEditorial, getGroup, summarizeRevision } from "./store";
import {
  checkReadyDraft,
  editorFields,
  groupDraftShape,
  mergeDraftFields,
  parseMapping,
  zodIssues,
} from "./validation";

const draftInput = z.strictObject({
  version: z.number().int().nonnegative(),
  fields: z.record(z.string(), z.unknown()).optional(),
  mapping: z.unknown().optional(),
  icon: z.unknown().optional(),
  status: z.enum(["editing", "ready"]).optional(),
});

const iconInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("icon"), key: z.string() }),
  z.strictObject({
    kind: z.literal("logo"),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    sourceUrl: z.string().max(1000),
    sourceLabel: z.string().trim().min(1).max(300),
    basis: z.string().trim().min(1).max(1000),
    checkedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
]);

function stripWorkflow(entry: Editorial) {
  const { id: _id, candidateId: _candidateId, publicationStatus: _publicationStatus, verification: _verification, mapping: _mapping, ...fields } = entry;
  return fields;
}

async function activeRevision(tx: CatalogTransaction, pluginId: string, lock = false) {
  const query = tx.select().from(catalogPluginRevision)
    .where(and(eq(catalogPluginRevision.pluginId, pluginId), inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"])))
    .limit(1);
  const rows = lock ? await query.for("update") : await query;
  return rows[0] ?? null;
}

type IconDraft =
  | { kind: "icon"; key: PluginIconKey }
  | { kind: "logo"; sha256: string; sourceUrl: string; sourceLabel: string; basis: string; checkedAt: string };

function validateDraftValue<T>(parse: () => T, prefix: string): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof z.ZodError) throw new AdminError(422, "VALIDATION_FAILED", undefined, zodIssues(error, prefix));
    throw error;
  }
}

function validateIcon(value: unknown): IconDraft {
  const parsed = validateDraftValue(() => iconInput.parse(value), "icon.");
  if (parsed.kind === "icon" && !isPluginIconKey(parsed.key)) {
    throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "icon.key", message: "未知的代表性图标" }]);
  }
  if (parsed.kind === "logo" && !parsed.sourceUrl.startsWith("https://")) {
    throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "icon.sourceUrl", message: "Logo 来源必须使用 https" }]);
  }
  return parsed.kind === "icon"
    ? { kind: "icon", key: parsed.key as PluginIconKey }
    : parsed;
}

async function logoConfig(tx: CatalogTransaction, pluginId: string, value: unknown) {
  const parsed = validateIcon(value);
  if (parsed.kind === "icon") return parsed;
  const rows = await tx.select({ sha256: catalogLogoAsset.sha256 }).from(catalogLogoAsset)
    .where(eq(catalogLogoAsset.sha256, parsed.sha256)).limit(1);
  if (!rows[0]) throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "icon.sha256", message: "Logo 未上传" }]);
  return {
    ...parsed,
    path: "/plugin-icons/" + pluginId + "." + parsed.sha256.slice(0, 8) + ".webp",
  };
}

export async function savePluginDraft(pluginId: string, raw: unknown, actor: AdminIdentity) {
  const input = draftInput.parse(raw);
  await requireBaseline();
  return catalogDatabase().transaction(async (tx) => {
    const pluginRows = await tx.select().from(catalogPlugin).where(eq(catalogPlugin.id, pluginId)).limit(1).for("update");
    if (!pluginRows[0]) throw new AdminError(404, "NOT_FOUND");
    const baseline = await activeBaseline(tx);
    const baseEntry = baselineEditorial(baseline?.pkg).find((entry) => entry.id === pluginId);
    let current = await activeRevision(tx, pluginId, true);

    if (!current) {
      if (input.version !== 0) throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: 0 });
      const published = await tx.select().from(catalogPluginRevision)
        .where(and(eq(catalogPluginRevision.pluginId, pluginId), eq(catalogPluginRevision.state, "published")))
        .orderBy(desc(catalogPluginRevision.createdAt)).limit(1);
      const source = baseEntry ? stripWorkflow(baseEntry) : published[0]?.fields ?? {};
      const initialMapping = baseEntry?.mapping ?? published[0]?.mapping ?? null;
      if (!initialMapping) throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "mapping", message: "缺少来源映射" }]);
      const initialIcon = baseEntry
        ? baselineIcon(baseline?.pkg ?? null, pluginId, baseEntry.category)
        : published[0]?.icon ?? baselineIcon(baseline?.pkg ?? null, pluginId, "interface");
      const created = await tx.insert(catalogPluginRevision).values({
        pluginId,
        sourceCandidateId: baseEntry?.candidateId ?? published[0]?.sourceCandidateId ?? null,
        baselineReleaseId: baseline?.release.id ?? null,
        state: "editing",
        version: 1,
        fields: source,
        mapping: initialMapping,
        icon: initialIcon,
        intent: "publish",
        editorId: actor.id,
        editorName: actor.username,
      }).onConflictDoNothing().returning();
      if (!created[0]) {
        const winner = await activeRevision(tx, pluginId);
        throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: winner?.version ?? 0 });
      }
      current = created[0];
    } else if (current.version !== input.version) {
      throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: current.version });
    }
    if (current.state === "frozen") throw new AdminError(409, "REVISION_FROZEN");

    const fields = input.fields ? validateDraftValue(() => mergeDraftFields(current.fields, input.fields), "") : { ...current.fields };
    if (fields.category !== undefined) {
      const published = registryFromPackage(baseline?.pkg);
      const proposed = (await currentCategoryDraft(tx))?.definitions ?? published;
      if (input.fields && Object.hasOwn(input.fields, "category")) {
        const category = resolveCategory(proposed, fields.category);
        if (!category) throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "category", message: "请选择目录中的分类" }]);
        fields.category = category.id;
      } else {
        // Independent plugin edits can still use a category that is only scheduled for retirement.
        const category = resolveCategory(published, fields.category);
        if (category) fields.category = category.id;
      }
    }
    // Reject server-owned keys instead of silently accepting a role or status change.
    if (input.fields && Object.keys(input.fields).some((key) => ["id", "candidateId", "publicationStatus", "verification"].includes(key))) {
      throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "fields", message: "流程字段由服务端维护" }]);
    }
    validateDraftValue(() => editorFields(input.fields ?? {}), "");
    const mapping = validateDraftValue(() => input.mapping === undefined ? parseMapping(current.mapping) : parseMapping(input.mapping), "mapping.");
    const icon = input.icon === undefined ? current.icon : await logoConfig(tx, pluginId, input.icon);
    if (!icon) throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "icon", message: "缺少图标配置" }]);
    const status = input.status ?? (current.state === "ready" ? "ready" : "editing");
    if (status === "ready") {
      const ready = checkReadyDraft({ id: pluginId, candidateId: current.sourceCandidateId ?? baseEntry?.candidateId ?? "", fields, mapping });
      if (!ready.ok) throw new AdminError(422, "VALIDATION_FAILED", undefined, ready.issues);
    }

    const updated = await tx.update(catalogPluginRevision).set({
      fields,
      mapping,
      icon,
      state: status,
      version: current.version + 1,
      editorId: actor.id,
      editorName: actor.username,
      updatedAt: new Date(),
    }).where(and(eq(catalogPluginRevision.id, current.id), eq(catalogPluginRevision.version, current.version)))
      .returning();
    if (!updated[0]) throw new AdminError(409, "REVISION_CONFLICT");

    if (status === "ready") {
      await recordAudit({
        actor: { type: actor.role, id: actor.id, name: actor.username },
        action: "plugin.draft.ready",
        targetType: "plugin",
        targetId: pluginId,
        result: "success",
        detail: { version: updated[0].version, revisionId: updated[0].id },
      }, tx);
    }
    return summarizeRevision(updated[0]);
  });
}

const actionInput = z.strictObject({
  action: z.enum(["unpublish", "restore"]),
  version: z.number().int().nonnegative().optional(),
  reason: z.string().trim().min(1).max(1000),
});

export async function pluginAction(pluginId: string, raw: unknown, actor: AdminIdentity) {
  if (actor.role !== "admin") throw new AdminError(403, "FORBIDDEN");
  await requireBaseline();
  const input = actionInput.parse(raw);
  return catalogDatabase().transaction(async (tx) => {
    const pluginRows = await tx.select().from(catalogPlugin).where(eq(catalogPlugin.id, pluginId)).limit(1);
    if (!pluginRows[0]) throw new AdminError(404, "NOT_FOUND");
    const baseline = await activeBaseline();
    const baseEntry = baselineEditorial(baseline?.pkg).find((entry) => entry.id === pluginId);
    if (!baseEntry) throw new AdminError(409, "NOT_RELEASED");
    let current = await activeRevision(tx, pluginId, true);
    if (!current) {
      if (input.version !== undefined && input.version !== 0) {
        throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: 0 });
      }
      const created = await tx.insert(catalogPluginRevision).values({
        pluginId,
        sourceCandidateId: baseEntry.candidateId,
        baselineReleaseId: baseline?.release.id ?? null,
        state: "ready",
        version: 1,
        fields: stripWorkflow(baseEntry),
        mapping: baseEntry.mapping,
        icon: baselineIcon(baseline?.pkg ?? null, pluginId, baseEntry.category),
        intent: input.action === "unpublish" ? "unpublish" : "publish",
        editorId: actor.id,
        editorName: actor.username,
      }).onConflictDoNothing().returning();
      if (!created[0]) {
        const winner = await activeRevision(tx, pluginId);
        throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: winner?.version ?? 0 });
      }
      current = created[0];
    } else {
      if (!input.version || input.version !== current.version) {
        throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: current.version });
      }
      if (current.state === "frozen") throw new AdminError(409, "REVISION_FROZEN");
      if (input.action === "restore") {
        const ready = checkReadyDraft({ id: pluginId, candidateId: current.sourceCandidateId ?? baseEntry.candidateId, fields: current.fields, mapping: current.mapping });
        if (!ready.ok) throw new AdminError(422, "VALIDATION_FAILED", undefined, ready.issues);
      }
      const updated = await tx.update(catalogPluginRevision).set({
        intent: input.action === "unpublish" ? "unpublish" : "publish",
        state: "ready",
        version: current.version + 1,
        editorId: actor.id,
        editorName: actor.username,
        updatedAt: new Date(),
      }).where(and(eq(catalogPluginRevision.id, current.id), eq(catalogPluginRevision.version, current.version)))
        .returning();
      if (!updated[0]) throw new AdminError(409, "REVISION_CONFLICT");
      current = updated[0];
    }
    await recordAudit({
      actor: { type: "admin", id: actor.id, name: actor.username },
      action: input.action === "unpublish" ? "plugin.unpublish" : "plugin.restore",
      targetType: "plugin",
      targetId: pluginId,
      result: "success",
      reason: input.reason,
      detail: { revisionId: current.id, version: current.version },
    }, tx);
    return summarizeRevision(current);
  });
}

const groupInput = z.strictObject({
  version: z.number().int().nonnegative(),
  fields: z.unknown(),
  status: z.enum(["editing", "ready"]).optional(),
});

export async function saveGroupDraft(groupId: string, raw: unknown, actor: AdminIdentity) {
  const input = groupInput.parse(raw);
  await requireBaseline();
  const fields = groupDraftShape.parse(input.fields);
  if (fields.id !== groupId) throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "fields.id", message: "分组 ID 不可修改" }]);
  return catalogDatabase().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogErasureLockKey})`);
    const members = [...new Set([fields.parentPluginId, ...fields.memberIds, ...(fields.standaloneIds ?? [])]
      .filter((id): id is string => Boolean(id)))];
    const [erased] = members.length ? await tx.select().from(catalogErasedIdentity)
      .where(inArray(catalogErasedIdentity.digest, members.map(id => erasedDigest("plugin", id)))).limit(1) : [];
    if (erased) throw new AdminError(409, "CATALOG_IDENTITY_ERASED");
    const current = await tx.select().from(catalogGroupRevision)
      .where(and(eq(catalogGroupRevision.groupId, groupId), inArray(catalogGroupRevision.state, ["editing", "ready", "frozen"])))
      .limit(1).for("update");
    const baseline = await activeBaseline();
    if (input.status === "ready" || (input.status === undefined && current[0]?.state === "ready")) {
      try { checkPublicationGranularity([fields]); }
      catch (error) { throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "fields.publicationMode", message: error instanceof Error ? error.message : "请确认收录粒度" }]); }
    }
    if (!current[0]) {
      if (input.version !== 0) throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: 0 });
      const created = await tx.insert(catalogGroupRevision).values({
        groupId,
        baselineReleaseId: baseline?.release.id ?? null,
        state: input.status ?? "editing",
        version: 1,
        fields,
        editorId: actor.id,
        editorName: actor.username,
      }).onConflictDoNothing().returning();
      if (!created[0]) {
        const winner = await tx.select().from(catalogGroupRevision)
          .where(and(eq(catalogGroupRevision.groupId, groupId), inArray(catalogGroupRevision.state, ["editing", "ready", "frozen"]))).limit(1);
        throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: winner[0]?.version ?? 0 });
      }
      return groupSummary(created[0]);
    }
    if (current[0].version !== input.version) {
      throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: current[0].version });
    }
    if (current[0].state === "frozen") throw new AdminError(409, "REVISION_FROZEN");
    const updated = await tx.update(catalogGroupRevision).set({
      fields,
      state: input.status ?? (current[0].state === "ready" ? "ready" : "editing"),
      version: current[0].version + 1,
      editorId: actor.id,
      editorName: actor.username,
      updatedAt: new Date(),
    }).where(and(eq(catalogGroupRevision.id, current[0].id), eq(catalogGroupRevision.version, current[0].version)))
      .returning();
    if (!updated[0]) throw new AdminError(409, "REVISION_CONFLICT");
    return groupSummary(updated[0]);
  });
}

function groupSummary(row: typeof catalogGroupRevision.$inferSelect) {
  return {
    id: row.id,
    groupId: row.groupId,
    state: row.state,
    version: row.version,
    fields: row.fields,
    baselineReleaseId: row.baselineReleaseId,
    editorName: row.editorName,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const deleteGroupInput = z.strictObject({
  version: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(1000),
});

/**
 * Removes a group from the next release. The tombstone is a ready revision, so
 * it can be selected with the unpublish changes that made the group invalid.
 */
export async function deleteGroupDraft(groupId: string, raw: unknown, actor: AdminIdentity) {
  const input = deleteGroupInput.parse(raw);
  await requireBaseline();
  return catalogDatabase().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogErasureLockKey})`);
    const baseline = await activeBaseline();
    const baseGroups = (baseline?.pkg.groups ?? []) as { id?: string }[];
    const current = await tx.select().from(catalogGroupRevision)
      .where(and(eq(catalogGroupRevision.groupId, groupId), inArray(catalogGroupRevision.state, ["editing", "ready", "frozen"])))
      .limit(1).for("update");
    let summary;
    if (current[0]) {
      if (input.version !== current[0].version) throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: current[0].version });
      if (current[0].state === "frozen") throw new AdminError(409, "REVISION_FROZEN");
      const updated = await tx.update(catalogGroupRevision).set({
        fields: { id: groupId, deleted: true },
        state: "ready",
        version: current[0].version + 1,
        editorId: actor.id,
        editorName: actor.username,
        updatedAt: new Date(),
      }).where(and(eq(catalogGroupRevision.id, current[0].id), eq(catalogGroupRevision.version, current[0].version))).returning();
      if (!updated[0]) throw new AdminError(409, "REVISION_CONFLICT");
      summary = groupSummary(updated[0]);
    } else {
      if (input.version !== 0) throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: 0 });
      if (!baseGroups.some((group) => group.id === groupId)) throw new AdminError(404, "NOT_FOUND");
      const created = await tx.insert(catalogGroupRevision).values({
        groupId,
        baselineReleaseId: baseline?.release.id ?? null,
        state: "ready",
        version: 1,
        fields: { id: groupId, deleted: true },
        editorId: actor.id,
        editorName: actor.username,
      }).onConflictDoNothing().returning();
      if (!created[0]) throw new AdminError(409, "REVISION_CONFLICT");
      summary = groupSummary(created[0]);
    }
    await recordAudit({
      actor: { type: actor.role, id: actor.id, name: actor.username },
      action: "group.delete",
      targetType: "group",
      targetId: groupId,
      result: "success",
      reason: input.reason,
      detail: { revisionId: summary.id, version: summary.version },
    }, tx);
    return summary;
  });
}

export { getGroup };
