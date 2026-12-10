import { z } from "zod";
import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { moderationPage, queueModes, reportDetails } from "@/server/admin/moderation-queue";

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  const identity = await requireStaff(request);
  const params = new URL(request.url).searchParams;
  const mode = z.enum(queueModes).parse(params.get("mode") ?? "comments");
  const id = params.get("comment");
  return adminResponse(id ? await reportDetails(id, mode, params.get("cursor")) : await moderationPage(mode, params.get("cursor"), identity.role));
});
