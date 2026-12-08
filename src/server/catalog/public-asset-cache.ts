import { createHash } from "node:crypto";

export type AssetScope = { releaseId: string | null; fingerprint: string | null; releaseRevision: string | null };
export type AssetRequest = { kind: "logo" | "avatar"; name: string; path: string; owner?: string; hash: string; contentType: string; maxBytes: number };
type StoredAsset = { path: string; bytesBase64: string };
type ValidAsset = { bytes: Buffer; contentType: string };

function parseAsset(kind: string, name: string): AssetRequest | undefined {
  const logo = kind === "logo" && /^([a-z0-9-]+)\.([a-f0-9]{8})\.(webp|png)$/.exec(name);
  if (logo) return { kind: "logo", name, path: "/plugin-icons/" + name, hash: logo[2],
    contentType: logo[3] === "png" ? "image/png" : "image/webp", maxBytes: 24 * 1024 };
  const avatar = kind === "avatar" && /^([a-z0-9-]+)-([a-f0-9]{12})\.webp$/.exec(name);
  if (avatar) return { kind: "avatar", name, owner: avatar[1], path: "/author-avatars/" + name,
    hash: avatar[2], contentType: "image/webp", maxBytes: 75_000 };
}

/** Each batch checks the active release after its last request joins. Only validated bytes are reusable;
 * failures/misses are not retained, and at most 128 entries (~9.6 MB) are held.
 * The fingerprint and row revision are essential: permanent erasure rewrites
 * existing releases, including unpublished data outside the public fingerprint.
 */
export function createPublicAssetReader<Scope extends AssetScope>(dependencies: {
  readScope: () => Promise<Scope>;
  readAsset: (scope: Scope, request: AssetRequest) => Promise<StoredAsset | null | undefined>;
}) {
  const entries = new Map<string, Promise<ValidAsset | null>>();
  let queued: Promise<Scope> | undefined;
  function nextScope() {
    if (!queued) {
      queued = new Promise<void>(resolve => setTimeout(resolve, 4)).then(() => {
        // Close admission before taking the DB snapshot. A request after a
        // committed withdrawal must never join a read already in flight.
        queued = undefined;
        return dependencies.readScope();
      });
    }
    return queued;
  }
  return async (kind: string, name: string): Promise<ValidAsset | null> => {
    const request = parseAsset(kind, name);
    if (!request) return null;
    const scope = await nextScope();
    if (!scope.releaseId || !scope.fingerprint || !scope.releaseRevision) return null;
    const key = JSON.stringify([scope.releaseId, scope.fingerprint, scope.releaseRevision, kind, name]);
    const hit = entries.get(key);
    if (hit) {
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    }
    const pending = (async () => {
      const asset = await dependencies.readAsset(scope, request);
      if (!asset || asset.path !== request.path) return null;
      // Reject oversized payloads before allocating their decoded bytes.
      if (asset.bytesBase64.length > Math.ceil(request.maxBytes / 3) * 4) return null;
      const bytes = Buffer.from(asset.bytesBase64, "base64");
      if (bytes.length > request.maxBytes || !createHash("sha256").update(bytes).digest("hex").startsWith(request.hash)) return null;
      return { bytes, contentType: request.contentType };
    })();
    entries.set(key, pending);
    if (entries.size > 128) entries.delete(entries.keys().next().value!);
    try {
      const result = await pending;
      if (!result && entries.get(key) === pending) entries.delete(key);
      return result;
    } catch (error) {
      if (entries.get(key) === pending) entries.delete(key);
      throw error;
    }
  };
}
