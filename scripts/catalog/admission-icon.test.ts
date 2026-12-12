import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { releaseAvatarOverrides } from "../../src/server/catalog/release-avatars";
import { readmeLogo } from "./admission-images";
import { packageIcon } from "./admission-icon";

const image = (owner: string, day: string) => ({ path: "/author-avatars/" + owner + "-" + day + ".webp", sourceUrl: "https://github.com/" + owner + ".png",
  checkedAt: "2026-12-" + day + "T12:00:00Z", bytesBase64: "AQID" });
test("publishing another plugin preserves the previous owners; a newer observation supersedes an override", () => {
  const a = image("one", "05"), b = image("two", "06"), c = image("three", "07"), stale = image("two", "04");
  const urls = ["One","Two","Three"].map(name => "https://github.com/" + name + "/plugin");
  const overrides = releaseAvatarOverrides(urls, { two: stale }, { three: c }, { one: a }, { two: b, outsider: c });
  assert.deepEqual(overrides, { one: a, two: b, three: c });
  assert.deepEqual(releaseAvatarOverrides(urls.slice(0,2), { one: image("one","08") }, {}, overrides), { two: b });
});
test("a package icon is fetched only from the installation unit and keeps its fixed source", async () => {
  const path = "packages/plugin/art/icon.svg";
  const file = { type: "file", encoding: "base64", path, content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 96"><rect width="128" height="96"/></svg>').toString("base64") };
  const icon = await packageIcon({ icon: "./art/icon.svg" }, "packages/plugin", async p => { assert.equal(p, path); return file; },
    p => "https://github.com/example/repo/blob/" + "a".repeat(40) + "/" + p, "Plugin", "2026-12-11");
  assert.ok(icon);
  const info = await sharp(icon.bytes).metadata(); assert.equal(info.format, "png"); assert.equal(info.width, 128); assert.equal(info.height, 96);
  assert.ok(icon.meta.sourceUrl.endsWith("/" + path)); assert.equal(icon.meta.checkedAt, "2026-12-11");
  const noRead = async () => { assert.fail("unexpected read"); };
  assert.equal(await packageIcon({}, "", noRead, String, "", ""), undefined);
  for (const value of ["../other/icon.png", "https://example.com/icon.png"]) await assert.rejects(packageIcon({ icon: value }, "", noRead, String, "", ""), /路径/);
  await assert.rejects(packageIcon({ icon: "icon.svg" }, "", async () => file, String, "", ""), /未能读取/);
});

test("an official product logo in a package README is distinguished from other projects and screenshots", async () => {
  const doc = { path: "packages/notes/README.md", text: "![Notes logo](https://example.org/logo.png)\n" +
    "![Host logo](host.png)\n![Notes logo](../host/logo.png)\n![Notes screenshot](screen.png)\n" +
    '<img src="./art/brand.png" alt="Notes Logo" />' };
  const entry = readmeLogo(doc, "example/suite", "a".repeat(40), "main", "packages/notes", ["notes"]);
  assert.equal(entry?.path, "packages/notes/art/brand.png");
  const bytes = await sharp({ create: { width: 16, height: 16, channels: 3, background: "red" } }).png().toBuffer();
  const read = async (path: string) => ({ type: "file", path, encoding: "base64", content: bytes.toString("base64") });
  assert.equal((await packageIcon({}, "packages/notes", read, String, "Notes", "2026-12-11", entry))?.meta.sourceUrl, entry?.path);
  assert.equal((await packageIcon({ icon: "icon.png" }, "packages/notes", read, String, "Notes", "2026-12-11", entry))?.meta.sourceUrl, "packages/notes/icon.png");
  assert.equal(readmeLogo({ ...doc, path: "README.md" }, "example/suite", "a".repeat(40), "main", "packages/notes", ["notes"]), undefined);
});
