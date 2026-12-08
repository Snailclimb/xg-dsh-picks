import { and, eq, sql } from "drizzle-orm";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { catalogDatabase } from "@/server/catalog/db";
import { catalogRelease } from "@/server/catalog/schema";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { createPublicAssetReader } from "@/server/catalog/public-asset-cache";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const missing = () => new Response(null, { status: 404, headers });
const readAsset = createPublicAssetReader({
  readScope: readPublicCatalog,
  async readAsset({ releaseId, fingerprint, releaseRevision, publicAssetPaths }, request) {
    if (!publicAssetPaths.has(request.path)) return null;
    const packageData = catalogRelease.inputPackage;
    const expression = request.kind === "logo" ? sql`${packageData}->'assets'->${request.path}::text`
      : sql`coalesce(${packageData}->'authorAvatars'->${request.owner}::text, ${packageData}->'observation'->'snapshot'->'authorAvatars'->${request.owner}::text)`;
    const [row] = await catalogDatabase().select({ asset: sql<{ path: string; bytesBase64: string } | null>`${expression}` })
      .from(catalogRelease).where(and(eq(catalogRelease.id, releaseId!), eq(catalogRelease.dataFingerprint, fingerprint!), eq(catalogRelease.status, "succeeded"),
        sql`${catalogRelease.updatedAt}::text = ${releaseRevision}`));
    return row?.asset;
  },
});

export async function GET(_request: Request, { params }: RouteContext<"/api/catalog/[kind]/[name]">) {
  const { kind, name } = await params;
  if (!runtimeCatalogEnabled()) return missing();
  const asset = await readAsset(kind, name);
  if (!asset) return missing();
  return new Response(new Uint8Array(asset.bytes), { headers: { ...headers, "Content-Type": asset.contentType } });
}
