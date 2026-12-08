import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { readWorkbench } from "@/server/admin/workbench";
import { catalogMode } from "@/server/catalog/config";
import { readCatalogOverview } from "@/server/catalog/overview";

export const GET = adminRoute(async (request: Request) => {
  checkAdminRequest(request, false);
  const identity = await requireStaff(request);
  const data = catalogMode() === "db" ? await readCatalogOverview() : await readWorkbench();
  return adminResponse({ viewer: { username: identity.username, role: identity.role }, ...data });
});

export const dynamic = "force-dynamic";
