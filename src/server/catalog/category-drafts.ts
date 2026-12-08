import { inArray, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { AdminIdentity } from "../admin/auth";
import { recordAudit } from "../admin/audit";
import { assertActorLive, lockRoleGuard } from "../admin/guard";
import { AdminError } from "../admin/http";
import { catalogDatabase, type CatalogWriter } from "./db";
import { tryCatalogTransactionLock } from "./lock";
import { catalogCategoryRevision, catalogRelease } from "./schema";
import { activeBaseline } from "./store";
import { categoryDefinitions, categoryProblems, registryFromPackage } from "./category-validation";

const draftInput = z.strictObject({
  revision: z.strictObject({ id: z.uuid(), version: z.number().int().positive() }).nullable(),
  definitions: categoryDefinitions,
  status: z.enum(["editing", "ready"]),
});

export async function currentCategoryDraft(db: Pick<CatalogWriter, "select"> = catalogDatabase()): Promise<typeof catalogCategoryRevision.$inferSelect | null> {
  const [draft] = await db.select().from(catalogCategoryRevision)
    .where(inArray(catalogCategoryRevision.state, ["editing", "ready", "frozen"])).limit(1);
  return draft ?? null;
}

export async function saveCategoryDraft(raw: unknown, actor: AdminIdentity) {
  if (actor.role !== "admin") throw new AdminError(403, "FORBIDDEN");
  const input = draftInput.parse(raw);
  return catalogDatabase().transaction(async tx => {
    if (!await tryCatalogTransactionLock(tx)) throw new AdminError(409, "RELEASE_BUSY");
    await lockRoleGuard(tx, false);
    await assertActorLive(tx, actor);
    const baseline = await activeBaseline(tx);
    if (!baseline) throw new AdminError(409, "BASELINE_REQUIRED");
    const draft = await currentCategoryDraft(tx);
    if (draft?.state === "frozen") throw new AdminError(409, "REVISION_FROZEN");
    if ((draft?.id ?? null) !== (input.revision?.id ?? null) || (draft?.version ?? 0) !== (input.revision?.version ?? 0)) {
      throw new AdminError(409, "REVISION_CONFLICT");
    }
    const problems = categoryProblems(input.definitions, registryFromPackage(baseline.pkg));
    for (const previous of draft?.definitions ?? []) {
      if (!input.definitions.some(category => category.id === previous.id)) {
        problems.push({ path: "categories." + previous.id, message: "已保存的分类 ID 必须保留，可通过停用迁移" });
      }
    }
    const known = new Set([...registryFromPackage(baseline.pkg), ...(draft?.definitions ?? [])].map(category => category.id));
    const added = input.definitions.filter(category => !known.has(category.id)).map(category => category.id);
    if (added.length) {
      const historical = await tx.execute<{ id: string }>(sql`
        select distinct category->>'id' as id
        from ${catalogRelease}, jsonb_array_elements(${catalogRelease.inputPackage}->'categories') as category
        where ${catalogRelease.status} = 'succeeded'
          and category->>'id' in (${sql.join(added.map(id => sql`${id}`), sql`, `)})
      `);
      for (const { id } of historical.rows) problems.push({ path: "categories." + id, message: "此分类 ID 已用于历史发布，请使用新 ID" });
    }
    if (problems.length) throw new AdminError(422, "VALIDATION_FAILED", undefined, problems);
    const fields = { definitions: input.definitions, state: input.status, version: (draft?.version ?? 0) + 1 };
    const [saved] = draft
      ? await tx.update(catalogCategoryRevision).set(fields).where(eq(catalogCategoryRevision.id, draft.id)).returning()
      : await tx.insert(catalogCategoryRevision).values(fields).returning();
    await recordAudit({
      actor: { type: "admin", id: actor.id, name: actor.username },
      action: "category.draft." + input.status,
      targetType: "category_revision", targetId: saved.id, result: "success",
      detail: { version: saved.version, categories: input.definitions.length },
    }, tx);
    return saved;
  });
}
