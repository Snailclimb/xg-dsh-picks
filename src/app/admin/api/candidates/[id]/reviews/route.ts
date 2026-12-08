import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { reviewCandidate } from "@/server/catalog/candidates";

export const POST = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
    requireCatalogDb();
  const identity = await requireStaff(request);
  const { id } = await context.params;
  const result = await reviewCandidate(id, await adminJsonBody(request, 64_000), identity, request.headers.get("idempotency-key"));
  return adminResponse(result);
});

export const dynamic = "force-dynamic";
