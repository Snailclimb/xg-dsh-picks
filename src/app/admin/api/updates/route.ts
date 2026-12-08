import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { publishAnnouncement } from "@/server/admin/plugin-updates";

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  const identity = await requireStaff(request);
  return adminResponse(await publishAnnouncement(await adminJsonBody(request, 40_000), identity, request.headers.get("Idempotency-Key")));
});
