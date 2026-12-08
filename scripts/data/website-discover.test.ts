import assert from "node:assert/strict";
import test from "node:test";
import { collectWebsite } from "./website-discover";

const item = (id: string) => ({ id, name: id, url: "https://github.com/owner/repo", description: { zh: "插件" } });
const page = (n: number, ids: string[]) => ({
  page: n, limit: 100, total: 101, totalPages: 2,
  generatedAt: "2026-11-16T00:00:00.000Z", source: "stale", plugins: ids.map(item),
});
test("分页、按来源 ID 去重，并保留同仓库不同插件与缓存状态", async () => {
  const report = await collectWebsite("growth7d", 2, async (url) => {
    assert.equal(new URL(url).searchParams.get("sort"), "growth7d");
    return new URL(url).searchParams.get("page") === "1" ? page(1, ["a", "b"]) : page(2, ["a", "c"]);
  });
  assert.deepEqual(report.plugins.map((entry) => entry.id), ["a", "b", "c"]);
  assert.equal(report.complete, false);
  assert.equal(report.pages[0].source, "stale");
});
test("请求预算限制为一页，不能宣称完整", async () => {
  let calls = 0;
  const report = await collectWebsite("stars", 1, async () => { calls++; return page(1, ["a"]); });
  assert.equal(calls, 1);
  assert.equal(report.complete, false);
});
test("结构异常、错误页码和中途失败不可静默成功", async () => {
  await assert.rejects(collectWebsite("stars", 1, async () => ({ error: "blocked" })));
  await assert.rejects(collectWebsite("stars", 1, async () => page(2, ["a"])));
  await assert.rejects(collectWebsite("stars", 2, async (url) => {
    if (new URL(url).searchParams.get("page") === "2") throw new Error("HTTP 429");
    return page(1, ["a"]);
  }), /429/);
});
test("跨页快照变化要求重试", async () => {
  await assert.rejects(collectWebsite("stars", 2, async (url) => {
    const n = Number(new URL(url).searchParams.get("page"));
    return { ...page(n, [String(n)]), total: n === 1 ? 101 : 102 };
  }), /快照变化/);
});
test("允许负增长并保留来源的仓库推送时间", async () => {
  const report = await collectWebsite("active", 1, async () => ({
    ...page(1, []), total: 1, totalPages: 1,
    plugins: [{ ...item("a"), growth24h: -1, growth7d: -2, pushedAt: "2026-11-16T12:00:00Z" }],
  }));
  assert.equal(report.plugins[0].growth7d, -2);
  assert.equal(report.plugins[0].pushedAt, "2026-11-16T12:00:00Z");
});
