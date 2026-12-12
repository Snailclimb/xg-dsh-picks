import assert from "node:assert/strict";
import { test } from "node:test";
import { entries, groups as rawGroups, plugins } from "./fixtures/directory";
import { findPlugins, initialFilters, readFilters, writeFilters } from "../../src/lib/filters";
import { directoryFilterQuery, directoryQuery, pluginHref, returnDirectoryHref } from "../../src/lib/plugin-links";
import {
  directoryUnits, groupDirectory, groupPluginIds, loadedDirectory, readDirectoryPage, writeDirectoryPage,
} from "../../src/lib/directory";
import { checkDirectoryGroups } from "./groups";

const groups = checkDirectoryGroups(rawGroups, entries);
const web = groups.find((group) => group.id === "dsh-web")!;

test("directory links retain a category added to the live catalog", () => {
  const search = "?category=live-catalog-category&page=2";
  assert.equal(pluginHref("example-plugin", search), "/plugins/example-plugin" + search);
  assert.equal(returnDirectoryHref(search), "/" + search + "#plugins");
});

test("loading more preserves the directory validation key while links retain the page", () => {
  assert.equal(directoryFilterQuery("?page=2"), "");
  const search = "?q=PDF&category=live-catalog-category&saved=1&featured=1&sort=stars";
  const second = writeDirectoryPage(search, 2);
  assert.equal(directoryFilterQuery(second), search);
  assert.equal(directoryQuery(second), second);
  assert.equal(directoryFilterQuery("?page=3&ref=guide&" + search.slice(1)), search);
  for (const key of ["q", "category", "saved", "featured", "sort"]) {
    const params = new URLSearchParams(second);
    params.delete(key);
    assert.notEqual(directoryFilterQuery(params.toString()), search, key);
  }
});

test("directory groups cover shared repositories and preserve every plugin ID once", () => {
  const units = directoryUnits(plugins, groups);
  const ids = units.flatMap((unit) => unit.type === "group" ? unit.plugins.map(({ id }) => id) : [unit.plugin.id]);
  assert.equal(ids.length, plugins.length);
  assert.deepEqual(new Set(ids), new Set(plugins.map(({ id }) => id)));
  assert.equal(units.filter((unit) => unit.type === "group").length, groups.length);
  assert.equal(web.memberIds.length, 19);
  assert.deepEqual(web.standaloneIds, ["zhu1090093659-dsh-client-ui-session-id"]);
  assert.equal(groupPluginIds(web)[0], "zhu1090093659-dsh-web-all");
});

test("directory relations reject duplicate membership, missing members and group references", () => {
  assert.throws(() => checkDirectoryGroups([
    { ...web, memberIds: [...web.memberIds, web.parentPluginId!] },
  ], entries), /重复分组成员/);
  assert.throws(() => checkDirectoryGroups([{ ...web, memberIds: [...web.memberIds, "missing"] }], entries), /未发布/);
  assert.throws(() => checkDirectoryGroups([{ ...web, parentPluginId: web.id }], entries), /未发布/);
  assert.throws(() => checkDirectoryGroups([{ ...web, sources: ["https://example.com/source"] }], entries));
  assert.throws(() => checkDirectoryGroups([{ ...web, sources: groups.find((group) => group.id === "scriptor")!.sources }], entries),
    /证据必须来自成员所在仓库/);
  assert.throws(() => checkDirectoryGroups(groups.filter((group) => group !== web), entries), /缺少目录关系/);
});

test("directory batches keep earlier entries and stop at the total without clearing unrelated URL state", () => {
  const units = directoryUnits(plugins, groups);
  const first = loadedDirectory(units, 1);
  const second = loadedDirectory(units, 2);
  const last = loadedDirectory(units, 999);
  assert.equal(first.visible.length, 18);
  assert.equal(first.hasMore, true);
  assert.deepEqual(second.visible, units.slice(0, 36));
  assert.deepEqual(last.visible, units);
  assert.equal(last.hasMore, false);
  assert.equal(loadedDirectory(units, NaN).batches, 1);
  assert.deepEqual(loadedDirectory([], 3), { batches: 1, hasMore: false, visible: [] });
  assert.equal(readDirectoryPage("?page=2"), 2);
  for (const query of ["?page=0", "?page=-1", "?page=1e3", "?page=99999999999999999999"]) {
    assert.equal(readDirectoryPage(query), 1);
  }
  const query = "?q=Archive&page=3&ref=guide";
  assert.equal(writeDirectoryPage(writeFilters(query, { ...readFilters(query), category: "interface" }), 1),
    "?q=Archive&ref=guide&category=interface");
});

test("search, category, bookmarks and metric sorting stay flat and include off-page suite members", () => {
  const target = "zhu1090093659-dsh-client-ui-session-id";
  const first = loadedDirectory(directoryUnits(plugins, groups), 1);
  assert.equal(first.visible.some((unit) => unit.type === "plugin" && unit.plugin.id === target), false);
  for (const filters of [
    { ...initialFilters, query: "DSH 会话 ID 助手" },
    { ...initialFilters, category: "interface" as const },
    { ...initialFilters, saved: true },
    { ...initialFilters, sort: "npm" as const },
  ]) {
    assert.equal(groupDirectory(filters), false);
    const matches = findPlugins(plugins, filters, new Set([target]));
    assert.ok(directoryUnits(matches, []).some((unit) => unit.type === "plugin" && unit.plugin.id === target));
  }
});

test("suite detail links keep directory context without changing the share URL", () => {
  const [parent, member] = groupPluginIds(web);
  const directory = "?q=browser&category=writing&saved=1&sort=npm&page=2";
  const first = new URL(pluginHref(parent, directory + "&returnTo=https://example.test"), "http://localhost");
  const second = new URL(pluginHref(member, first.search), first);
  assert.equal(first.search, directory);
  assert.equal(second.pathname, "/plugins/" + member);
  assert.equal(returnDirectoryHref(second.search), "/" + directory + "#plugins");
  assert.equal(pluginHref(member), "/plugins/" + member);
});
