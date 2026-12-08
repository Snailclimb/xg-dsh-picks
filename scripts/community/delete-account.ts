import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../../src/server/admin/audit";
import { closeAdminDatabase, adminDatabase } from "../../src/server/admin/db";
import { lockRoleGuard } from "../../src/server/admin/guard";
import { adminUser } from "../../src/server/admin/schema";
import { comments, feedback, reports, user } from "../../src/server/community/schema";

const tombstone = "83e1afb5-7f78-4b4c-8cf2-321433b4656c";
const email = "deleted-comment-placeholder@internal.invalid";

export async function deleteRequestedAccount(requestId: string, operator: string, confirmedUserId: string) {
  const db = adminDatabase();
  await db.transaction(async tx => {
    await lockRoleGuard(tx, false);
    const [actor] = await tx.select().from(adminUser).where(eq(adminUser.username, operator)).for("share");
    if (actor?.role !== "admin" || actor.status !== "active") throw new Error("ADMIN_REQUIRED");
    const [target] = await tx.select({ id: user.id }).from(user).where(eq(user.id, confirmedUserId)).for("update");
    const [request] = await tx.select().from(feedback).where(eq(feedback.id, requestId)).for("update");
    if (!target || target.id === tombstone || !request || request.userId !== target.id || request.status !== "pending" ||
        request.input.kind !== "support" || request.input.topic !== "delete_account") throw new Error("MATCHING_PENDING_REQUEST_REQUIRED");

    // Do not cascade-delete other authors' replies to this user's root comments.
    // The shared placeholder cannot log in and has no provider or sessions.
    await tx.insert(user).values({ id: tombstone, email, name: "已删除账号", status: "suspended", suspendedAt: new Date() })
      .onConflictDoNothing({ target: user.id });
    const [placeholder] = await tx.select({ email: user.email, status: user.status }).from(user).where(eq(user.id, tombstone));
    if (placeholder?.email !== email || placeholder.status !== "suspended") throw new Error("INVALID_DELETION_PLACEHOLDER");
    const own = eq(comments.userId, target.id);
    await tx.update(comments).set({
      body: null, experience: null, status: "deleted", submissionKey: sql`gen_random_uuid()`,
      submissionHash: "0".repeat(64), revision: sql`${comments.revision} + 1`, updatedAt: sql`statement_timestamp()`,
    }).where(own);
    await tx.update(reports).set({ result: "removed", handledAt: sql`statement_timestamp()` })
      .where(and(isNull(reports.handledAt), inArray(reports.commentId, tx.select({ id: comments.id }).from(comments).where(own))));
    await tx.update(comments).set({ userId: tombstone }).where(own);
    await tx.delete(user).where(eq(user.id, target.id));
    await recordAudit({ actor: { type: "cli", id: actor.id, name: actor.username }, action: "support.account_deleted",
      targetType: "feedback", targetId: requestId, result: "success" }, tx);
  });
}

async function main() {
  const [requestId, admin, flag, userId, ...extra] = process.argv.slice(2);
  if (!requestId || !admin || flag !== "--confirm-user" || !userId || extra.length) {
    throw new Error("用法：npm run community:delete-account -- <申请编号> <管理员账号> --confirm-user <用户ID>");
  }
  await deleteRequestedAccount(z.uuid().parse(requestId), z.string().trim().min(1).max(32).parse(admin), z.uuid().parse(userId));
  console.log("已删除账号。删除操作已记录在后台审计。");
}
if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof Error && /^(用法：|ADMIN_REQUIRED$|MATCHING_PENDING_REQUEST_REQUIRED$|INVALID_DELETION_PLACEHOLDER$)/.test(error.message)
      ? error.message : "未能删除账号，请检查参数、迁移和数据库连接。");
    process.exitCode = 1;
  }).finally(closeAdminDatabase);
}
