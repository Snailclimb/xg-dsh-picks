import { z } from "zod";
import { adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { introductionFields } from "@/server/catalog/introduction";
import { quickPublish } from "@/server/catalog/quick-publish";

const input = z.strictObject({
  baselineReleaseId: z.string().regex(/^rel-[a-z0-9-]{1,100}$/),
  draftVersion: z.number().int().nonnegative(),
  fields: introductionFields,
});

export const PATCH = adminRoute(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  checkAdminRequest(request, true);
  requireCatalogDb();
  const actor = await requireAdmin(request);
  const { id } = await context.params;
  const pluginId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).parse(id);
  const change = input.parse(await adminJsonBody(request, 18_000));
  return adminResponse(await quickPublish({ action: "introduction", pluginIds: [pluginId], ...change }, actor, request.headers.get("idempotency-key")));
});
