import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { feedbackPage } from "@/server/admin/feedback-queue";
export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  const params = new URL(request.url).searchParams;
  const identity = await requireStaff(request);
  return adminResponse(await feedbackPage(params, identity.role));
});
