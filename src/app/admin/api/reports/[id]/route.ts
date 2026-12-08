import { z } from "zod";
import { recordAudit } from "@/server/admin/audit";
import { adminDatabase } from "@/server/admin/db";
import { assertSelfLive, lockRoleGuard } from "@/server/admin/guard";
import { AdminError, adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { idempotent, requireIdempotencyKey } from "@/server/admin/idempotency";
import { CommunityError, moderateCommentIn, reviewCommentIn } from "@/server/community/store";

const reason = z.string().trim().min(1).max(500);
const input = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["hide", "dismiss", "restore"]), groupVersion: z.string().regex(/^\d+:[0-9a-f]{32}$/).optional(), reason }),
  z.strictObject({ action: z.enum(["approve", "reject"]), reason: reason.optional(), revision: z.number().int().min(1).max(2147483646) }),
]);

export const POST = adminRoute(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  const identity = await requireStaff(request);
  const id = z.uuid().parse((await params).id);
  const data = input.parse(await adminJsonBody(request));
  const key = requireIdempotencyKey(request.headers.get("idempotency-key"));
  const action = ("revision" in data ? "comment." : "report.") + data.action;
  return adminResponse(await adminDatabase().transaction(async tx => {
    await lockRoleGuard(tx, false);
    const actor = await assertSelfLive(tx, identity);
    return (await idempotent(tx, { actorId: actor.id, action, key }, { id, data }, async () => {
      try {
        if ("revision" in data) await reviewCommentIn(tx, id, data.revision, data.action, actor.username);
        else await moderateCommentIn(tx, id, data.action, actor.username, data.groupVersion);
      }
      catch (error) {
        if (error instanceof CommunityError) throw new AdminError(error.status, error.code);
        throw error;
      }
      await recordAudit({ actor: { type: actor.role === "admin" ? "admin" : "editor", id: actor.id, name: actor.username }, action,
        targetType: "comment", targetId: id, reason: data.reason, result: "success" }, tx);
      return { id };
    })).result;
  }));
});
