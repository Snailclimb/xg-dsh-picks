import { z } from "zod";
import { decodeAuditCursor, listAudit } from "@/server/admin/audit";
import { adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";

const filter = z.strictObject({
  action: z.string().regex(/^[a-z][a-z0-9._-]{0,80}$/).optional(),
  result: z.enum(["success", "failure"]).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  await requireAdmin(request);
  const url = new URL(request.url);
  const input = filter.parse(Object.fromEntries(url.searchParams));
  const cursor = decodeAuditCursor(input.cursor ?? null);
  if (input.cursor && !cursor) return adminResponse({ error: "VALIDATION_FAILED" }, 422);
  const page = await listAudit({ ...input, cursor });
  return adminResponse({
    items: page.items.map(item => ({
      id: item.id,
      occurredAt: item.occurredAt.toISOString(),
      actorType: item.actorType,
      actorName: item.actorName,
      action: item.action,
      targetType: item.targetType,
      targetId: item.targetId,
      result: item.result,
      reason: item.reason,
      detail: item.detail,
    })),
    nextCursor: page.nextCursor,
  });
});

export const dynamic = "force-dynamic";
