import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import catalog from "../../src/data/generated/catalog.json";
import { generatedAvatars, authorLogos, availableIconImage, githubOwnerAvatar, githubRepositoryOwner, iconByPlugin, pluginIconFor, pluginIconKeys } from "../../src/data/plugin-icons";
import { checkPluginIcons } from "./icons";
import { projectRoot } from "./storage";

const plugins = catalog.plugins;

test("local GitHub avatars use only valid repository owners", () => {
  assert.equal(githubRepositoryOwner("https://github.com/Tencent/BrowserSkill"), "Tencent");
  const owner = "fixture-owner";
  const url = "https://github.com/Fixture-Owner/example";
  assert.equal(githubOwnerAvatar(url), undefined);
  generatedAvatars[owner] = "/author-avatars/fixture.webp";
  try {
    assert.equal(githubOwnerAvatar(url), generatedAvatars[owner]);
  } finally {
    delete generatedAvatars[owner];
  }
  for (const url of [undefined, "https://github.com/", "https://github.com/Tencent", "https://github.com/Tencent/repo/tree/main",
    "https://github.com.evil.example/Tencent/repo", "http://github.com/Tencent/repo", "https://github.com/-invalid/repo", "invalid"]) {
    assert.equal(githubOwnerAvatar(url), undefined);
    assert.equal(githubRepositoryOwner(url), undefined);
  }
});

test("image failures fall back from logo to avatar and then to the representative icon", () => {
  assert.equal(availableIconImage("logo", "avatar", []), "logo");
  assert.equal(availableIconImage("logo", "avatar", ["logo"]), "avatar");
  assert.equal(availableIconImage("logo", "avatar", ["logo", "avatar"]), undefined);
  assert.equal(availableIconImage(undefined, "avatar", []), "avatar");
});

test("all public plugins resolve to an explicit representative icon or a verified logo", () => {
  assert.doesNotThrow(() => checkPluginIcons(plugins));
  assert.equal(new Set([...Object.keys(iconByPlugin), ...Object.keys(authorLogos)]).size, plugins.length);
  for (const plugin of plugins) {
    const icon = pluginIconFor(plugin);
    assert.ok(icon.kind === "logo" || icon.kind === "icon");
  }
});

test("author logos are local, small, and carry source metadata", () => {
  for (const [id, logo] of Object.entries(authorLogos)) {
    const file = join(projectRoot, "public", logo.path.replace(/^\//, ""));
    assert.ok(existsSync(file), id);
    assert.ok(statSync(file).size <= 24 * 1024, id);
    assert.match(logo.path, /^\/plugin-icons\/[a-z0-9-]+\.[a-f0-9]{8}\.(webp|png)$/);
    assert.match(logo.sourceUrl, /^https:\/\//);
    assert.ok(logo.basis.length > 10);
  }
});

test("representative icons are stable and unknown plugins fall back by category", () => {
  const first = plugins.map(plugin => JSON.stringify(pluginIconFor(plugin)));
  const second = plugins.map(plugin => JSON.stringify(pluginIconFor(plugin)));
  assert.deepEqual(first, second);
  assert.equal(pluginIconKeys.length, new Set(pluginIconKeys).size);
  assert.deepEqual(pluginIconFor({ id: "future-plugin", category: "research" }), { kind: "icon", key: "library" });
});
