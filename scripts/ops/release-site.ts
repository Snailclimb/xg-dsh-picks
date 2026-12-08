import releaseData from "../../src/data/generated/release.json";
import { runtimeCatalogEnabled } from "../../src/server/catalog/config";
import { activeBaseline } from "../../src/server/catalog/store";

const release: { releaseId: string | null; sourceCommit: string | null; dataFingerprint: string | null } = releaseData;
export function releaseSiteOrigin(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.pathname !== "/" ||
      url.username || url.password || url.search || url.hash) throw new Error("INVALID_RELEASE_SITE");
  return url.origin;
}

export async function verifyServingRelease(raw: string) {
  const origin = releaseSiteOrigin(raw);
  let expected = release;
  if (runtimeCatalogEnabled()) {
    const baseline = await activeBaseline();
    if (!baseline || baseline.release.status !== "succeeded") throw new Error("ACTIVE_CATALOG_RELEASE_MISMATCH");
    const { id: releaseId, sourceCommit, dataFingerprint } = baseline.release;
    expected = { releaseId, sourceCommit, dataFingerprint };
  }
  if (!expected.releaseId || !expected.sourceCommit || !expected.dataFingerprint) throw new Error("FROZEN_RELEASE_REQUIRED");
  const response = await fetch(origin + "/api/release-identity", {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("RELEASE_SITE_UNAVAILABLE");
  const active = await response.json();
  if (active?.releaseId !== expected.releaseId || active.sourceCommit !== expected.sourceCommit ||
      active.dataFingerprint !== expected.dataFingerprint) throw new Error("RELEASE_IDENTITY_MISMATCH");
  return expected.releaseId;
}
