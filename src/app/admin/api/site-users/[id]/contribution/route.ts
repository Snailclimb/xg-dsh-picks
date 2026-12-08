import { z } from "zod";
import { reviewSeniorContribution } from "@/server/admin/contributions";
import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";

export const POST = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  const identity = await requireAdmin(request);
  const { id } = await context.params;
  return adminResponse(await reviewSeniorContribution(z.uuid().parse(id), await adminJsonBody(request), identity, request.headers.get("idempotency-key")));
});
