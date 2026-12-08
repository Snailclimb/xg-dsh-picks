import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { deleteGroupDraft, saveGroupDraft } from "@/server/catalog/drafts";

export const PUT = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
    requireCatalogDb();
  const identity = await requireStaff(request);
  const { id } = await context.params;
  return adminResponse({ group: await saveGroupDraft(id, await adminJsonBody(request, 64_000), identity) });
});

export const DELETE = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
    requireCatalogDb();
  const identity = await requireStaff(request);
  const { id } = await context.params;
  return adminResponse({ group: await deleteGroupDraft(id, await adminJsonBody(request, 16_000), identity) });
});

export const dynamic = "force-dynamic";
