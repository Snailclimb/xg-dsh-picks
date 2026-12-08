import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { getGroup } from "@/server/catalog/store";

export const GET = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, false);
    requireCatalogDb();
  await requireStaff(request);
  const { id } = await context.params;
  const group = await getGroup(id);
  return adminResponse({ group });
});

export const dynamic = "force-dynamic";
