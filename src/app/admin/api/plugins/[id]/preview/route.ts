import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { buildPluginPreview } from "@/server/catalog/preview";

export const GET = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, false);
    requireCatalogDb();
  await requireStaff(request);
  const { id } = await context.params;
  const preview = await buildPluginPreview(id);
  if (!preview) return adminResponse({ error: "NOT_FOUND" }, 404);
  return adminResponse(preview);
});

export const dynamic = "force-dynamic";
