import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { saveCategoryDraft } from "@/server/catalog/category-drafts";
import { requireCatalogDb } from "@/server/catalog/http";

export const PATCH = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  requireCatalogDb();
  const actor = await requireAdmin(request);
  return adminResponse({ draft: await saveCategoryDraft(await adminJsonBody(request, 96_000), actor) });
});
