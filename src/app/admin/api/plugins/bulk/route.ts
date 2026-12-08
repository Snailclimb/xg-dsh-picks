import { z } from "zod";
import { AdminError, adminJsonBody, adminResponse, adminRoute, checkAdminRequest, requireAdmin } from "@/server/admin/http";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { requireCatalogDb } from "@/server/catalog/http";
import { erasePlugins } from "@/server/catalog/plugin-erasure";
import { quickPublish } from "@/server/catalog/quick-publish";

const pluginIds = z.array(z.string().regex(/^[a-z0-9-]{1,120}$/)).min(1).max(50).transform(ids => [...new Set(ids)].sort());
const input = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("unpublish"), pluginIds }),
  z.strictObject({ action: z.literal("delete"), pluginIds, currentPassword: z.string().min(1).max(128) }),
]);

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  requireCatalogDb();
  if (!runtimeCatalogEnabled()) throw new AdminError(409, "QUICK_PUBLISH_UNAVAILABLE");
  const actor = await requireAdmin(request);
  const body = input.parse(await adminJsonBody(request, 8192));
  const key = request.headers.get("idempotency-key");
  if (body.action === "delete") return adminResponse(await erasePlugins(body.pluginIds, body.currentPassword, actor, key));
  return adminResponse(await quickPublish(body, actor, key));
});
