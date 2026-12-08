import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { savePluginDraft } from "@/server/catalog/drafts";

export const PATCH = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
    requireCatalogDb();
  const identity = await requireStaff(request);
  const { id } = await context.params;
  return adminResponse({ draft: await savePluginDraft(id, await adminJsonBody(request, 96_000), identity) });
});

export const dynamic = "force-dynamic";
