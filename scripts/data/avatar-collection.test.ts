import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { collectAuthorAvatars, collectCandidateAvatars, materializeAuthorAvatars } from "./avatar-collection";
import { checkObservations } from "./catalog";
import type { Observations } from "./schema";

test("collects each new owner once, keeps successful data on failure, and materializes frozen bytes", async () => {
  const snapshot: Observations = { schemaVersion: 1, repositories: {}, plugins: {} };
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#abcdef" } }).png().toBuffer();
  let calls = 0;
  const urls = ["https://github.com/Tencent/One", "https://github.com/Tencent/Two"];
  const first = await collectAuthorAvatars(snapshot, urls, { now: Date.parse("2026-01-01T00:00:00Z"), download: async url => { assert.equal(url, "https://avatars.githubusercontent.com/tencent?s=128"); calls++; return image; } });
  assert.equal(first.succeeded, 1);
  assert.equal(calls, 1);
  checkObservations(snapshot);
  const original = structuredClone(snapshot.authorAvatars!.tencent);
  const skipped = await collectAuthorAvatars(snapshot, urls, { now: Date.parse("2026-01-02T00:00:00Z"), download: async () => { throw new Error("unexpected"); } });
  assert.equal(skipped.skipped, 1);
  const failed = await collectAuthorAvatars(snapshot, urls, { now: Date.parse("2026-03-01T00:00:00Z"), download: async () => { throw new Error("offline"); } });
  assert.equal(failed.failed, 1);
  assert.deepEqual(failed.failedOwners, ["tencent"]);
  assert.deepEqual(snapshot.authorAvatars!.tencent, original);
  const refreshedImage = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#fedcba" } }).png().toBuffer();
  const refreshed = await collectAuthorAvatars(snapshot, urls, { now: Date.parse("2026-03-01T00:00:00Z"), download: async () => refreshedImage });
  assert.equal(refreshed.succeeded, 1);
  assert.notEqual(snapshot.authorAvatars!.tencent.path, original.path);
  const current = snapshot.authorAvatars!.tencent;
  const root = await mkdtemp(join(tmpdir(), "dsh-avatar-"));
  try {
    await import("node:fs/promises").then(({ mkdir }) => mkdir(join(root, "src/data/generated"), { recursive: true }));
    await materializeAuthorAvatars(snapshot, root);
    const manifest = JSON.parse(await readFile(join(root, "src/data/generated/author-avatars.json"), "utf8"));
    assert.equal(manifest.tencent.path, current.path);
    assert.deepEqual(await readFile(join(root, "public", current.path.slice(1))), Buffer.from(current.bytesBase64, "base64"));
    snapshot.authorAvatars!.tencent.bytesBase64 = Buffer.from("wrong").toString("base64");
    await assert.rejects(materializeAuthorAvatars(snapshot, root), /AVATAR_HASH_MISMATCH/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("candidate avatars are stored separately and reused on subsequent collections", async () => {
  const snapshot: Observations = { schemaVersion: 1, repositories: {}, plugins: {} };
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#abcdef" } }).png().toBuffer();
  const urls = ["https://github.com/Example/one", "https://github.com/Example/two"];
  let calls = 0;
  const options = { now: Date.parse("2026-11-17T00:00:00Z"), download: async (url: string) => {
    assert.equal(url, "https://avatars.githubusercontent.com/example?s=128");
    calls++;
    return image;
  } };
  const first = await collectCandidateAvatars(snapshot, urls, options);
  assert.equal(first.succeeded, 1);
  assert.ok(snapshot.candidateAvatars?.example?.bytesBase64);
  assert.equal(snapshot.authorAvatars, undefined);
  checkObservations(snapshot);
  const second = await collectCandidateAvatars(snapshot, urls, options);
  assert.equal(second.skipped, 1);
  assert.equal(calls, 1);
});
