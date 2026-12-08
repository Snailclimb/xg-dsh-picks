import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { getRelease } from "@/server/catalog/store";

export const GET = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, false);
    requireCatalogDb();
  await requireStaff(request);
  const { id } = await context.params;
  const release = await getRelease(id);
  if (!release) return adminResponse({ error: "NOT_FOUND" }, 404);
  return adminResponse({ release });
});

export const dynamic = "force-dynamic";
