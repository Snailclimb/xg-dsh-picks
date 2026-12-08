import { z } from "zod";
import { AdminError, adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { requireCatalogDb } from "@/server/catalog/http";
import { publishDataRelease } from "@/server/catalog/releases";

const input = z.strictObject({ releaseId: z.string().regex(/^rel-[a-z0-9-]{1,100}$/) });

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  requireCatalogDb();
  if (!runtimeCatalogEnabled()) throw new AdminError(409, "QUICK_PUBLISH_UNAVAILABLE");
  const actor = await requireAdmin(request);
  const { releaseId } = input.parse(await adminJsonBody(request, 1024));
  return adminResponse(await publishDataRelease(releaseId, actor));
});
