import { adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { getCandidate } from "@/server/catalog/store";

export const GET = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, false);
    requireCatalogDb();
  const identity = await requireStaff(request);
  const { id } = await context.params;
  const candidate = await getCandidate(id);
  if (!candidate) return adminResponse({ error: "NOT_FOUND" }, 404);
  return adminResponse({ viewer: { username: identity.username, role: identity.role }, candidate });
});

export const dynamic = "force-dynamic";
