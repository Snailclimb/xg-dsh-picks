import { z } from "zod";
import { reviewFeedback } from "@/server/admin/contributions";
import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";

export const POST = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  const identity = await requireStaff(request);
  const { id } = await context.params;
  return adminResponse(await reviewFeedback(z.uuid().parse(id), await adminJsonBody(request), identity, request.headers.get("idempotency-key")));
});
