import { z } from "zod";
import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { quickPublish } from "@/server/catalog/quick-publish";

const actionInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("feature"), featured: z.boolean() }),
  z.strictObject({ action: z.literal("unpublish") }),
]);

export const POST = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  requireCatalogDb();
  const actor = await requireAdmin(request);
  const pluginId = z.string().regex(/^[a-z0-9-]{1,120}$/).parse((await context.params).id);
  const action = actionInput.parse(await adminJsonBody(request, 1024));
  return adminResponse(await quickPublish({ pluginIds: [pluginId], ...action }, actor, request.headers.get("idempotency-key")));
});
