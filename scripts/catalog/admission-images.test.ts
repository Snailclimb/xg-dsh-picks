import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { imageCandidates } from "./admission-images";
import { imageUploadTarget, publishImage } from "./admission-author";

import { prepareCover } from "./admission-cover";

const sha = "a".repeat(40);
const unit = { canonical: "author/desktop", branch: "main", sha, subpath: "packages/dsh-worktree" };
const doc = { path: unit.subpath + "/README.md", text: "# Worktree\n\n" + "A session can own its own Git worktree. ".repeat(4) };

test("a nested package can select its own pinned image from the parent README", () => {
  const rootDoc = { path: "README.md", text: [
    "![Worktree](docs/worktree-panel.png)", "![CI badge](docs/worktree-badge.png)",
    '<img src="docs/worktreebackup.png" alt="unrelated">', "![Another panel](docs/chat.png)",
    "![Worktree](https://example.com/worktree.png)",
  ].join("\n") };
  const result = imageCandidates({ ...unit, doc, rootDoc });
  assert.deepEqual(result, [{ label: "Worktree", url: "https://raw.githubusercontent.com/author/desktop/" + sha + "/docs/worktree-panel.png",
    document: "https://github.com/author/desktop/blob/" + sha + "/README.md" }]);
});

test("README text and logos cannot become a representative image", () => {
  const text = doc.text + "\n![Product logo](art/logo.png)\n![README 原文摘录](art/excerpt.png)";
  assert.deepEqual(imageCandidates({ ...unit, doc: { ...doc, text }, rootDoc: null }), []);
});

const material = { name: "Worktree", summary: "管理工作树", evidence: "independent worktree", sourceDocUrl: "https://github.com/author/desktop/blob/" + sha + "/README.md" };
const candidate = (name: string) => ({ label: name, url: "https://example.com/" + name, document: material.sourceDocUrl });

test("a suitable author image takes precedence, even after an unreadable or unsuitable candidate", async () => {
  const bytes = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ffff00" } }).png().toBuffer();
  let reviewed = 0;
  const cover = await prepareCover({ ...material, candidates: ["broken", "text", "panel"].map(candidate) },
    async url => url.pathname === "/broken" ? Buffer.from("not an image") : bytes, {
      review: async () => ({ accepted: ++reviewed === 2, reason: "" }),
      comic: async () => { throw Error("unexpected generation"); },
    });
  assert.equal(reviewed, 2);
  assert.equal(cover.original, bytes);
  assert.match(cover.provenance, /panel$/);
});

test("when no suitable image exists, use only a verified generated cover or return its failure", async () => {
  const input = { ...material, candidates: [] };
  const unused = async (): Promise<never> => { throw Error("unexpected author image"); };
  const bytes = Buffer.from("generated");
  const cover = await prepareCover(input, unused, { review: unused, comic: async () => bytes });
  assert.equal(cover.original, bytes);
  assert.match(cover.provenance, /奶油像素漫画.*dshnav/);
  await assert.rejects(prepareCover(input, unused, { review: unused, comic: async () => { throw Error("标识有误"); } }), /标识有误/);
});

test("image upload checks its destination before preparing the cover", async (t) => {
  const keys = ["PLUGIN_IMAGE_OSS_BUCKET", "PLUGIN_IMAGE_OSS_REGION", "NEXT_PUBLIC_PLUGIN_IMAGE_BASE"] as const;
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i];
  }));
  const unused = { ...material, get candidates(): never { throw new Error("unexpected cover preparation"); } };
  const id = "demo-plugin";
  process.env.PLUGIN_IMAGE_OSS_BUCKET = "test-bucket";
  process.env.PLUGIN_IMAGE_OSS_REGION = "test-region";
  delete process.env.NEXT_PUBLIC_PLUGIN_IMAGE_BASE;
  await assert.rejects(publishImage(id, unused), /NEXT_PUBLIC_PLUGIN_IMAGE_BASE/);
  for (const base of ["https://media.example.invalid/plugin-intros/", "http://media.example.org/covers/",
    "https://media.example.org/covers", "https://media.example.org/covers/?token=example"]) {
    process.env.NEXT_PUBLIC_PLUGIN_IMAGE_BASE = base;
    await assert.rejects(publishImage(id, unused), /HTTPS/);
  }
  process.env.NEXT_PUBLIC_PLUGIN_IMAGE_BASE = "https://media.example.org/covers/";
  assert.equal(imageUploadTarget(id).url.href, "https://media.example.org/covers/demo-plugin.webp");
  assert.throws(() => imageUploadTarget("../other"), /ID/);
  for (const key of ["PLUGIN_IMAGE_OSS_BUCKET", "PLUGIN_IMAGE_OSS_REGION"]) {
    const value = process.env[key]!;
    delete process.env[key];
    await assert.rejects(publishImage(id, unused), /存储桶和区域/);
    process.env[key] = value;
  }
});
