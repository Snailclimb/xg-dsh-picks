import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { exportRelease } from "@/server/catalog/releases";

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
    requireCatalogDb();
  const identity = await requireAdmin(request);
  const result = await exportRelease(await adminJsonBody(request, 64_000), identity, request.headers.get("idempotency-key"));
  return adminResponse(result, 201);
});

export const dynamic = "force-dynamic";
