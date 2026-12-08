import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { RepositoryOwner } from "../../src/components/repository-owner";
import { publicPlugins, publishedComponentPlugins } from "../../src/data/public-catalog";
import { publicAuthor, publicAuthorPluginCount } from "../../src/data/public-authors";
import { authorHref, authorPage, indexAuthors } from "../../src/lib/authors";
import { compileCatalog } from "../data/catalog";
import editorial from "../../content/plugins/editorial.json";
import reviews from "../../data/candidates/reviews.json";
import snapshot from "../../data/observations/snapshot.json";
import type { Editorial, Observations, Review } from "../data/schema";

const base = publicPlugins[0];
test("owner identity ignores case, joins repositories and subplugins, not display names", () => {
  const plugins = [
    { ...base, id: "one", repositoryUrl: "https://github.com/Tencent/one", author: "A" },
    { ...base, id: "two", repositoryUrl: "https://github.com/tencent/two", author: "B" },
    { ...base, id: "three", repositoryUrl: "https://github.com/TENCENT/one", subpath: "plugins/three", author: "C" },
    { ...base, id: "other", repositoryUrl: "https://github.com/other/repo", author: "A" },
    { ...base, id: "invalid", repositoryUrl: "https://example.com/tencent/repo", author: "A" },
  ];
  const index = indexAuthors(plugins);
  assert.deepEqual(index.get("tencent")?.plugins.map(p => p.id), ["one", "two", "three"]);
  assert.equal(index.size, 2);
  assert.equal(authorHref("Tencent"), "/authors/tencent");
});

test("actual owner component hides entry at 0/1/2 and shows total at 3", () => {
  for (const count of [0, 1, 2, 3]) {
    const html = renderToStaticMarkup(createElement(RepositoryOwner, {
      author: "Display name", repositoryUrl: "https://github.com/Tencent/repo", pluginCount: count, variant: "inline",
    }));
    assert.equal(html.includes("查看该作者的全部插件"), count === 3);
    assert.ok(html.includes("https://github.com/Tencent"));
    if (count === 3) {
      assert.ok(html.includes('href="/authors/tencent"'));
      assert.ok(html.includes("查看该作者的全部插件 · 3"));
    }
  }
});

test("published source count is independent of pagination and account casing", () => {
  const indexed = indexAuthors(publicPlugins);
  for (const [account, author] of indexed) {
    assert.equal(publicAuthor(account.toUpperCase())?.plugins.length, author.plugins.length);
    assert.equal(publicAuthorPluginCount(author.plugins[0].repositoryUrl), author.plugins.length);
  }
  assert.equal(publicAuthor("unknown-account-for-test"), undefined);
  assert.deepEqual(authorPage("2", 49), { page: 2, pages: 3, offset: 24 });
  assert.deepEqual(authorPage("999", 49), { page: 3, pages: 3, offset: 48 });
  for (const value of [undefined, "-1", "bad", "1.5", ["2", "3"]]) {
    assert.equal(authorPage(value, 49).page, 1);
  }
});

test("release compilation excludes draft and unpublished entries before owner indexing", () => {
  const entries = structuredClone(editorial) as Editorial[];
  const hidden = entries.slice(0, 2);
  hidden[0].publicationStatus = "draft";
  hidden[1].publicationStatus = "unpublished";
  const catalog = compileCatalog(entries, reviews as Review[], snapshot as Observations);
  const indexed = indexAuthors(catalog.plugins);
  const ids = [...indexed.values()].flatMap(author => author.plugins.map(p => p.id));
  for (const entry of hidden) assert.ok(!ids.includes(entry.id));
  assert.equal(catalog.plugins.length, publishedComponentPlugins.length - 2);
});
