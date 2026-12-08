import { z } from "zod";
import { AdminError, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { siteUserDetail } from "@/server/admin/site-users";

export const GET = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, false);
  await requireAdmin(request);
  const id = z.uuid().parse((await context.params).id);
  const detail = await siteUserDetail(id);
  if (!detail) throw new AdminError(404, "NOT_FOUND");
  return adminResponse({
    ...detail,
    createdAt: detail.createdAt.toISOString(),
    suspendedAt: detail.suspendedAt?.toISOString() ?? null,
  });
});

export const dynamic = "force-dynamic";
