import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createPublicAssetReader, type AssetScope } from "../../src/server/catalog/public-asset-cache";

const bytes = Buffer.from("verified image fixture");
const hash = createHash("sha256").update(bytes).digest("hex");
const name = `owner-${hash.slice(0, 12)}.webp`;
const stored = { path: "/author-avatars/" + name, bytesBase64: bytes.toString("base64") };

function fixture() {
  let scope: AssetScope = { releaseId: "release-1", fingerprint: "fingerprint-1", releaseRevision: "rev-1" };
  let asset: typeof stored | null = stored;
  let reads = 0, scopeReads = 0;
  let fail = false;
  const read = createPublicAssetReader({
    async readScope() { scopeReads++; if (fail) throw new Error("database unavailable"); return { ...scope }; },
    async readAsset() { reads++; return asset; },
  });
  return { read, setScope: (next: AssetScope) => { scope = next; }, setAsset: (next: typeof asset) => { asset = next; },
    failScope: () => { fail = true; }, counts: () => ({ reads, scopeReads }) };
}

test("concurrent requests share one active release check; a subsequent request checks again", async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 8 }, () => f.read("avatar", name)));
  for (const result of results) assert.deepEqual(result?.bytes, bytes);
  await f.read("avatar", name);
  assert.deepEqual(f.counts(), { reads: 1, scopeReads: 2 });
});

test("publish, unpublish, rollback and permanent erasure cannot reuse another scope's bytes", async () => {
  const f = fixture();
  assert.ok(await f.read("avatar", name));
  f.setScope({ releaseId: "release-2", fingerprint: "fingerprint-2", releaseRevision: "rev-2" });
  f.setAsset(null); // The new public package no longer contains this asset.
  assert.equal(await f.read("avatar", name), null);
  f.setScope({ releaseId: "release-1", fingerprint: "fingerprint-1", releaseRevision: "rev-1" });
  f.setAsset(stored);
  assert.ok(await f.read("avatar", name)); // Rollback to the unchanged package.
  assert.equal(f.counts().reads, 2);
  f.setScope({ releaseId: "release-1", fingerprint: "purged-fingerprint", releaseRevision: "rev-purged" });
  f.setAsset(null); // Erasure rewrites the same release ID.
  assert.equal(await f.read("avatar", name), null);
  f.setScope({ releaseId: null, fingerprint: null, releaseRevision: null });
  assert.equal(await f.read("avatar", name), null);
  assert.equal(f.counts().reads, 3);
});

test("a failed active-release check never serves cached bytes", async () => {
  const f = fixture();
  await f.read("avatar", name);
  f.failScope();
  await assert.rejects(f.read("avatar", name), /database unavailable/);
});

test("invalid paths, hashes and oversized data are rejected; misses are not cached", async () => {
  const f = fixture();
  assert.equal(await f.read("avatar", "../" + name), null);
  assert.deepEqual(f.counts(), { reads: 0, scopeReads: 0 });
  for (const asset of [null, { ...stored, path: "/wrong" }, { ...stored, bytesBase64: Buffer.from("wrong hash").toString("base64") },
    { ...stored, bytesBase64: Buffer.alloc(75_001).toString("base64") }]) {
    f.setAsset(asset);
    assert.equal(await f.read("avatar", name), null);
  }
  f.setAsset(stored);
  assert.deepEqual((await f.read("avatar", name))?.bytes, bytes);
  assert.equal(f.counts().reads, 5);
});

test("asset query failures are retried and same-name requests coalesce", async () => {
  let reads = 0;
  const read = createPublicAssetReader({
    async readScope() { return { releaseId: "r", fingerprint: "f", releaseRevision: "rev" }; },
    async readAsset() { if (++reads === 1) throw new Error("temporary"); return stored; },
  });
  await assert.rejects(read("avatar", name), /temporary/);
  assert.ok(await read("avatar", name));
  assert.equal(reads, 2);
});

test("LRU is bounded and validates logo types and size limits", async () => {
  let reads = 0;
  const read = createPublicAssetReader({
    async readScope() { return { releaseId: "r", fingerprint: "f", releaseRevision: "rev" }; },
    async readAsset(_scope, request) { reads++; return { ...stored, path: request.path }; },
  });
  for (let i = 0; i < 129; i++) assert.ok(await read("avatar", `owner${i}-${hash.slice(0, 12)}.webp`));
  await read("avatar", `owner0-${hash.slice(0, 12)}.webp`);
  assert.equal(reads, 130);
  assert.equal((await read("logo", `plugin.${hash.slice(0, 8)}.png`))?.contentType, "image/png");
});


test("erasing unpublished data invalidates bytes even when the public fingerprint is unchanged", async () => {
  const f = fixture();
  await f.read("avatar", name);
  f.setScope({ releaseId: "release-1", fingerprint: "fingerprint-1", releaseRevision: "rev-erased" });
  f.setAsset(null);
  assert.equal(await f.read("avatar", name), null);
  assert.equal(f.counts().reads, 2);
});

test("an old in-flight load cannot poison the new release cache", async () => {
  let revision = "old";
  let complete!: (value: typeof stored) => void;
  const started = Promise.withResolvers<void>();
  const pending = new Promise<typeof stored>(resolve => { complete = resolve; });
  const read = createPublicAssetReader({
    async readScope() { return { releaseId: "r", fingerprint: "f", releaseRevision: revision }; },
    async readAsset(scope) { started.resolve(); return scope.releaseRevision === "old" ? pending : null; },
  });
  const oldRequest = read("avatar", name);
  await started.promise;
  revision = "new";
  assert.equal(await read("avatar", name), null);
  complete(stored);
  await oldRequest;
  assert.equal(await read("avatar", name), null);
});

test("a request after a withdrawal cannot join a database version check already in flight", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let revision = "published";
  const read = createPublicAssetReader({
    async readScope() {
      const captured = revision;
      if (captured === "published") {
        started.resolve();
        await finish.promise;
      }
      return { releaseId: "r", fingerprint: "f", releaseRevision: captured };
    },
    async readAsset(scope) { return scope.releaseRevision === "published" ? stored : null; },
  });
  const old = read("avatar", name);
  await started.promise;
  revision = "erased";
  const fresh = read("avatar", name);
  finish.resolve();
  assert.equal(await fresh, null);
  assert.deepEqual((await old)?.bytes, bytes);
});
