import release from "@/data/generated/release.json";
import { runtimeCatalogEnabled } from "@/server/catalog/config";
import { readPublicCatalog } from "@/server/catalog/public-runtime";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  if (!runtimeCatalogEnabled()) return Response.json(release, { headers });
  try {
    const { releaseId, sourceCommit, fingerprint, generatedAt } = await readPublicCatalog();
    return Response.json({ releaseId, sourceCommit, dataFingerprint: fingerprint, generatedAt }, { headers });
  } catch {
    return Response.json({ error: "PUBLIC_CATALOG_UNAVAILABLE" }, { status: 503, headers });
  }
}
