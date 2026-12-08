import { adminHeaders, adminResponse, adminRoute, checkAdminRequest, requireStaff } from "@/server/admin/http";
import { requireCatalogDb } from "@/server/catalog/http";
import { activeBaseline, getLogo } from "@/server/catalog/store";

export const GET = adminRoute(async (request: Request, context: { params: Promise<{ sha: string }> }) => {
  checkAdminRequest(request, false);
    requireCatalogDb();
  await requireStaff(request);
  const { sha } = await context.params;
  if (!/^[a-f0-9]{64}$/.test(sha)) return adminResponse({ error: "NOT_FOUND" }, 404);
  const asset = await getLogo(sha) ?? Object.values((await activeBaseline())?.pkg.assets ?? {}).find((logo) => logo.sha256 === sha);
  if (!asset) return adminResponse({ error: "NOT_FOUND" }, 404);
  return new Response(Buffer.from(asset.bytesBase64, "base64"), {
    headers: adminHeaders({
      "content-type": asset.contentType,
      "content-length": String(Buffer.byteLength(asset.bytesBase64, "base64")),
      "cache-control": "private, max-age=300",
    }),
  });
});

export const dynamic = "force-dynamic";
