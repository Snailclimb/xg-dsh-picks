import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { repositoryRunDetail } from "@/server/repository-sync/detail";

export const GET = adminRoute(async (request: Request, { params }: { params: Promise<{ runId: string }> }) => {
  checkAdminRequest(request, false);
  return adminResponse(await repositoryRunDetail((await params).runId, await requireStaff(request)));
});
