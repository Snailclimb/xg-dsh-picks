import assert from "node:assert/strict";
import { test } from "node:test";
import type { DirectoryPlugin } from "@/data/catalog-types";
import {
  buildCommandGroups, directorySearchHref, flattenCommandGroups,
} from "@/lib/command-palette";
import {
  clearRecentPluginIds, normalizeRecentPluginIds, parseRecentPluginIds,
  readRecentPluginIds, recentPluginsLimit, recentPluginsStorageKey,
  recordRecentPlugin, writeRecentPluginIds,
} from "@/lib/recent-plugins";

function plugin(id: string, name: string, overrides: Partial<DirectoryPlugin> = {}): DirectoryPlugin {
  return {
    id,
    name,
    author: "Alice",
    repositoryUrl: "https://github.com/example/foo",
    summary: "Automates release checks",
    shortDescription: "自动检查发布结果",
    category: "development",
    tags: ["ci", "automation"],
    aliases: ["FT", "发布助手"],
    addedAt: "2026-01-01",
    metrics: { github: null, npm: { downloads: null } },
    ...overrides,
  };
}

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

const plugins = [
  plugin("foo", "Foo Tool"),
  plugin("bar", "Bar Writer", { author: "Bob", category: "writing", summary: "Polish articles", aliases: ["BW"] }),
];

test("recent history parses corrupted JSON and legacy shapes without throwing", () => {
  assert.deepEqual(parseRecentPluginIds("{broken"), []);
  assert.deepEqual(parseRecentPluginIds(null), []);
  assert.deepEqual(parseRecentPluginIds(JSON.stringify({ unrelated: true })), []);
  assert.deepEqual(parseRecentPluginIds(JSON.stringify(["foo", { id: "bar" }, { pluginId: "baz" }])), ["foo", "bar", "baz"]);
  assert.deepEqual(parseRecentPluginIds(JSON.stringify({ ids: ["foo", "bar"] })), ["foo", "bar"]);
  assert.deepEqual(parseRecentPluginIds(JSON.stringify({ plugins: [{ pluginId: "foo" }] })), ["foo"]);
});

test("recent history normalizes, deduplicates and truncates in most-recent-first order", () => {
  assert.deepEqual(normalizeRecentPluginIds(["a", " b ", "a", "", "c", "d", "e", "f"]), ["a", "b", "c", "d", "e"]);
  const storage = new MemoryStorage();
  assert.deepEqual(recordRecentPlugin(storage, "foo"), ["foo"]);
  assert.deepEqual(recordRecentPlugin(storage, "bar"), ["bar", "foo"]);
  assert.deepEqual(recordRecentPlugin(storage, "foo"), ["foo", "bar"]);
  for (const id of ["a", "b", "c", "d"]) recordRecentPlugin(storage, id);
  assert.deepEqual(readRecentPluginIds(storage), ["d", "c", "b", "a", "foo"]);
  assert.equal(readRecentPluginIds(storage).length, recentPluginsLimit);
  assert.deepEqual(JSON.parse(storage.getItem(recentPluginsStorageKey)!), readRecentPluginIds(storage));
});

test("recent history survives unavailable or failing browser storage", () => {
  const throwingStorage = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
    removeItem() { throw new Error("blocked"); },
  };
  assert.deepEqual(readRecentPluginIds(throwingStorage), []);
  assert.deepEqual(writeRecentPluginIds(throwingStorage, ["foo"]), ["foo"]);
  assert.deepEqual(recordRecentPlugin(throwingStorage, "foo"), ["foo"]);
  assert.doesNotThrow(() => clearRecentPluginIds(throwingStorage));
  assert.deepEqual(readRecentPluginIds(null), []);
});

test("clearing recent history removes the persisted key", () => {
  const storage = new MemoryStorage();
  recordRecentPlugin(storage, "foo");
  clearRecentPluginIds(storage);
  assert.equal(storage.getItem(recentPluginsStorageKey), null);
});

test("empty command query prioritizes valid recent plugins before pages", () => {
  const groups = buildCommandGroups({ plugins, recentIds: ["bar", "missing", "foo", "bar"], query: "" });
  assert.deepEqual(groups.map(group => group.id), ["recent", "pages"]);
  assert.deepEqual(groups[0].items.map(item => item.title), ["Bar Writer", "Foo Tool"]);
  assert.deepEqual(groups[1].items.map(item => item.title), ["首页目录", "趋势榜", "插件对比", "使用指南", "常见问题"]);
  assert.deepEqual(flattenCommandGroups(groups).slice(0, 2).map(item => item.href), ["/plugins/bar", "/plugins/foo"]);
});

test("plugin command matching reuses directory search semantics", () => {
  for (const query of ["ｆｏｏ ALICE", "ＦＴ 发布", "automation ci", "编程开发", "release checks", "自动检查 ALICE", "https://github.com/example/foo"]) {
    const groups = buildCommandGroups({ plugins, recentIds: [], query });
    assert.ok(groups[0]?.items.some(item => item.plugin?.id === "foo"), query);
  }
  const groups = buildCommandGroups({ plugins, recentIds: [], query: "BW" });
  assert.deepEqual(groups[0]?.items.map(item => item.plugin?.id), ["bar"]);
});

test("command pages support direct navigation and friendly no-result state data", () => {
  assert.deepEqual(buildCommandGroups({ plugins, recentIds: [], query: "trend" })[0].items.map(item => item.page?.id), ["trending"]);
  assert.deepEqual(buildCommandGroups({ plugins, recentIds: [], query: "对比" })[0].items.map(item => item.page?.id), ["compare"]);
  assert.deepEqual(buildCommandGroups({ plugins, recentIds: [], query: "no-such-command" }), []);
  const href = new URL(directorySearchHref("Foo Tool"), "https://example.test");
  assert.equal(href.pathname, "/");
  assert.equal(href.searchParams.get("q"), "Foo Tool");
  assert.equal(href.hash, "#plugins");
});
