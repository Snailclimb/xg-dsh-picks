import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/admin/audit";
import { adminDatabase } from "@/server/admin/db";
import { assertSelfLive, lockRoleGuard } from "@/server/admin/guard";
import { AdminError, adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { idempotent, requireIdempotencyKey } from "@/server/admin/idempotency";
import { user } from "@/server/community/auth-schema";

export const POST = adminRoute(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  const identity = await requireStaff(request);
  const id = z.uuid().parse((await params).id);
  const data = z.strictObject({ action: z.enum(["approve", "reject"]) }).parse(await adminJsonBody(request));
  const key = requireIdempotencyKey(request.headers.get("idempotency-key"));
  const action = "nickname." + data.action;
  return adminResponse(await adminDatabase().transaction(async tx => {
    await lockRoleGuard(tx, false);
    const actor = await assertSelfLive(tx, identity);
    return (await idempotent(tx, { actorId: actor.id, action, key }, { id, data }, async () => {
      const approve = data.action === "approve";
      const [updated] = await tx.update(user).set({
        nicknameRequestId: null,
        ...(approve && { approvedNickname: sql`${user.requestedNickname}`, requestedNickname: null }),
      }).where(and(eq(user.nicknameRequestId, id), eq(user.status, "active"))).returning({ id: user.id });
      if (!updated) throw new AdminError(409, "NICKNAME_REVIEW_CONFLICT");
      await recordAudit({ actor: { type: actor.role === "admin" ? "admin" : "editor", id: actor.id, name: actor.username }, action,
        targetType: "site_user", targetId: updated.id, detail: { requestId: id }, result: "success" }, tx);
      return { id };
    })).result;
  }));
});
