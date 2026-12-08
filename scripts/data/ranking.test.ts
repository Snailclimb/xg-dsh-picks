import assert from "node:assert/strict";
import { test } from "node:test";
import type { DirectoryPlugin } from "../../src/data/catalog-types";
import { findPlugins, initialFilters, rankingScore, readFilters, shorterSearchQuery, writeFilters } from "../../src/lib/filters";

const now = Date.parse("2026-11-16T12:00:00Z");
const plugin = (id: string, overrides: Partial<DirectoryPlugin> = {}): DirectoryPlugin => ({
  id, name: id, author: "author", repositoryUrl: "https://github.com/owner/repo",
  summary: "工具", category: "development", tags: ["工具", "开发"], aliases: [],
  addedAt: "2026-11-01", metrics: { github: null, npm: { downloads: null } }, ...overrides,
});
const github = { stars: 100, pushedAt: "2026-11-15T00:00:00Z", lastSuccessAt: "2026-11-16T00:00:00Z" };

test("composite ranking uses evidence instead of input order or editorial status", () => {
  const featured = plugin("a", { featured: "精选" });
  const active = plugin("b", { metrics: { github, npm: { downloads: null } } });
  assert.deepEqual(findPlugins([featured, active], initialFilters, new Set(), now).map(p => p.id), ["b", "a"]);
  assert.equal(rankingScore(featured, now), rankingScore({ ...featured, featured: undefined }, now));
  assert.ok(rankingScore(active, now) > rankingScore({ ...active, subpath: "packages/plugin" }, now));
  assert.ok(rankingScore(active, now) > rankingScore({ ...active, metrics: { ...active.metrics, github: { ...github, archived: true } } }, now));
  assert.ok(rankingScore(active, now) > rankingScore(active, now + 180 * 86400000));
  assert.ok(rankingScore(active, now) <= 100);
});

test("newest handles missing dates, ties and URL round trips", () => {
  const filters = readFilters("?sort=newest");
  assert.equal(filters.sort, "newest");
  assert.equal(writeFilters("?ref=guide", filters), "?ref=guide&sort=newest");
  const items = [plugin("missing", { addedAt: undefined }), plugin("old"), plugin("b", { addedAt: "2026-11-16" }), plugin("a", { addedAt: "2026-11-16" })];
  assert.deepEqual(findPlugins(items, filters, new Set(), now).map(p => p.id), ["a", "b", "old", "missing"]);
  assert.deepEqual(findPlugins([...items].reverse(), filters, new Set(), now), findPlugins(items, filters, new Set(), now));
});

test("name relevance precedes score; filters preserve membership", () => {
  const named = plugin("tool");
  const popular = plugin("popular", { summary: "tool", metrics: { github, npm: { downloads: null } } });
  assert.deepEqual(findPlugins([popular, named], { ...initialFilters, query: "tool" }, new Set(), now).map(p => p.id), ["tool", "popular"]);
  assert.deepEqual(findPlugins([popular, named], { ...initialFilters, saved: true }, new Set(["tool"]), now), [named]);
});

test("Chinese task queries prefer the requested capability and still respect directory filters", () => {
  const dispatch = plugin("dispatch", { category: "remote", summary: "接入微信和飞书，在手机上派发任务。" });
  const memes = plugin("memes", { category: "interface", summary: "在微信发图。", metrics: { github, npm: { downloads: null } } });
  const papers = plugin("papers", { category: "research", summary: "检索学术文献并导出引用。" });
  const items = [memes, dispatch, papers];
  const match = (query: string, category = "") => findPlugins(items, { ...initialFilters, query, category }, new Set(), now);
  assert.deepEqual(match("微信下任务"), [dispatch]);
  assert.deepEqual(match("微信"), [dispatch, memes]);
  assert.deepEqual(match("手机 派任务"), [dispatch]);
  assert.deepEqual(match("搜论文"), [papers]);
  assert.deepEqual(match("微信下任务", "interface"), []);
  assert.equal(shorterSearchQuery("微信高级指令"), "微信");
  assert.equal(shorterSearchQuery("微信"), undefined);
});

test("invalid and future signals contribute zero; half-lives and max popularity are exact", () => {
  const empty = plugin("empty", { addedAt: undefined });
  assert.equal(rankingScore(empty, now), 0);
  for (const addedAt of ["invalid", "2026-02-30", "2027-01-01"]) {
    assert.equal(rankingScore({ ...empty, addedAt }, now), 0);
  }
  const full = { ...empty, metrics: { github: { ...github, stars: 9999, pushedAt: new Date(now - 90 * 86400000).toISOString() }, npm: { downloads: { count: 99999, lastSuccessAt: github.lastSuccessAt } } } };
  assert.equal(rankingScore(full, now), 45 + 35 / 2);
  assert.equal(rankingScore({ ...full, metrics: { ...full.metrics, github: { ...full.metrics.github, archived: true } } }, now), (45 + 35 / 2) * 0.2);
  assert.equal(rankingScore(plugin("today", { addedAt: "2026-11-17" }), Date.parse("2026-11-16T16:00:00Z")), 20);
});

test("newest preserves detail context and groups occupy their highest ranked member", async () => {
  const { directoryUnits, groupDirectory } = await import("../../src/lib/directory");
  const { pluginHref, returnDirectoryHref } = await import("../../src/lib/plugin-links");
  const filters = { ...initialFilters, sort: "newest" as const };
  assert.equal(groupDirectory(filters), false);
  const search = "?category=development&sort=newest&page=2";
  assert.equal(pluginHref("test", search), "/plugins/test" + search);
  assert.equal(returnDirectoryHref(search), "/" + search + "#plugins");
  const items = [plugin("low"), plugin("high", { metrics: { github, npm: { downloads: null } } }), plugin("middle", { addedAt: "2026-11-16" })];
  const ranked = findPlugins(items, initialFilters, new Set(), now);
  const groups = [{ id: "group", name: "Group", kind: "repository" as const, memberIds: ["low", "high"] }];
  const units = directoryUnits(ranked, groups);
  assert.equal(units[0].type, "group");
  assert.deepEqual(new Set(units.flatMap(unit => unit.type === "group" ? unit.plugins.map(p => p.id) : [unit.plugin.id])), new Set(items.map(p => p.id)));
});
