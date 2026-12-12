import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryRecommendations } from "../../src/lib/category-recommendations";
import { selectPresentation } from "../../src/server/catalog/presentation";

const current = { id: "current", category: "development" };
const plugin = (id: string, featured = false) => ({
  id, name: id, category: current.category, author: "Author", repositoryUrl: "https://github.com/owner/" + id,
  summary: "Full introduction for " + id, featured: featured ? "pick" : undefined,
});

test("category recommendations pin fewer than four picks and keep every eligible alternative", () => {
  const candidates = [
    plugin("z"), plugin("c", true), plugin("a", true), plugin("b", true), plugin("d"),
    plugin(current.id, true), { ...plugin("outside", true), category: "research" },
  ];
  const { pinned, pool, slots, featuredOnly } = categoryRecommendations(candidates, current);
  assert.deepEqual(pinned.map(item => item.id), ["a", "b", "c"]);
  assert.deepEqual(pool.map(item => item.id), ["d", "z"]);
  assert.equal(slots, 1);
  assert.equal(featuredOnly, false);
});

test("four or more picks rotate exclusively without sending regular candidates", () => {
  for (const ids of [["a", "b", "c", "d"], ["a", "b", "c", "d", "e"]]) {
    const candidates = [plugin("regular"), ...ids.map(id => plugin(id, true)).reverse()];
    const { pinned, pool, slots, featuredOnly } = categoryRecommendations(candidates, current);
    assert.deepEqual(pinned, []);
    assert.deepEqual(pool.map(item => item.id), ids);
    assert.equal(slots, 4);
    assert.equal(featuredOnly, true);
  }
});

test("recommendation cards send only the displayed text and identity, including a summary fallback", () => {
  const pick = { ...plugin("brief", true), shortDescription: "Brief" };
  const regular = plugin("fallback");
  const { pinned, pool, slots } = categoryRecommendations([pick, regular], current);
  assert.deepEqual(pinned, [{
    id: pick.id, name: pick.name, author: pick.author, repositoryUrl: pick.repositoryUrl, summary: "Brief",
  }]);
  assert.equal(pool[0].summary, regular.summary);
  assert.equal(slots, 1);
  assert.deepEqual(categoryRecommendations([], current), { pinned: [], pool: [], slots: 0, featuredOnly: false });
});

test("card assets cover the entire rotation and keep the author's catalog-wide count", () => {
  const main = { ...plugin(current.id), repositoryUrl: "https://github.com/Author/main" };
  const others = ["a", "b", "c", "d", "e"].map(id => plugin(id, true));
  const { pinned, pool } = categoryRecommendations([main, ...others, plugin("unused")], current);
  const logo = { path: "/logo.png", sourceUrl: "", sourceLabel: "", checkedAt: "", basis: "" };
  const result = selectPresentation({
    registry: [], avatars: { author: "/avatar.png", owner: "/owner.png", unrelated: "/unused.png" },
    authorCounts: { author: 3, owner: 8, unrelated: 1 },
    icons: { iconByPlugin: { current: "code", a: "book", unused: "app-window" }, authorLogos: { e: logo, unused: logo } },
  }, [main, ...pinned, ...pool]);
  assert.deepEqual(result.icons, { iconByPlugin: { current: "code", a: "book" }, authorLogos: { e: logo } });
  assert.deepEqual(result.avatars, { author: "/avatar.png", owner: "/owner.png" });
  assert.deepEqual(result.authorCounts, { author: 3, owner: 8 });
});
