import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { feedbackPage } from "@/server/admin/feedback-queue";
export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  await requireStaff(request);
  return adminResponse(await feedbackPage(Object.fromEntries(new URL(request.url).searchParams)));
});
