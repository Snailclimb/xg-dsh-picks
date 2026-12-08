import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalPluginId, publicCommunityPluginIds, publicGroups, publicPlugin, publicPluginRedirect, publicPlugins, publishedComponentPlugins, suiteMembers } from "../../src/data/public-catalog";
import { publicAuthor } from "../../src/data/public-authors";
import { consolidateSuites, workbenchSuite } from "../../src/data/suite-consolidations";
import { findPlugins, initialFilters } from "../../src/lib/filters";

const suite = publicPlugin(workbenchSuite.id)!;
test("Workbench has one public entry across directory, owner counts and search", () => {
  assert.equal(suiteMembers.length, 28);
  assert.equal(publicPlugins.length, publishedComponentPlugins.length - 27);
  assert.equal(publicAuthor("FedericoBuilds")?.plugins.length, 1);
  assert.equal(publicGroups.some(group => group.id === "dsh-workbench"), false);
  const found = findPlugins(publicPlugins, { ...initialFilters, query: "Workbench Appshots" }, new Set());
  assert.deepEqual(found.map(p => p.id), [workbenchSuite.id]);
  assert.equal(suite.subpath, undefined);
  assert.match(suite.install!.command, /install-profile/);
});

test("all historical paths redirect and community records remain addressable", () => {
  for (const member of suiteMembers) {
    assert.ok(!publicPlugins.some(p => p.id === member.id));
    assert.equal(publicPluginRedirect(member.id), `/plugins/${suite.id}?component=${member.id}`);
    assert.equal(canonicalPluginId(member.id), suite.id);
    assert.equal(publicPlugin(member.id)?.id, member.id);
    assert.ok(publicCommunityPluginIds.includes(member.id));
  }
  assert.equal(publicPluginRedirect(suite.id), undefined);
  assert.equal(publicPluginRedirect("unknown"), undefined);
});

test("consolidation uses only published input and never merges unrelated repositories", () => {
  const other = publishedComponentPlugins.find(p => p.repositoryUrl !== workbenchSuite.repositoryUrl)!;
  assert.deepEqual(consolidateSuites([other]).plugins, [other]);
  assert.equal(consolidateSuites([]).plugins.length, 0);
  const subset = consolidateSuites([suiteMembers[0], other]);
  assert.deepEqual(subset.members.map(p => p.id), [suiteMembers[0].id]);
  assert.equal(subset.plugins.length, 2);
  assert.ok(!subset.plugins[0].aliases.includes(suiteMembers[1].name));
  const explicit = { ...suite, summary: "Published suite metadata wins" };
  const result = consolidateSuites([explicit, ...suiteMembers, other]);
  assert.equal(result.plugins.length, 2);
  assert.equal(result.plugins[0].summary, explicit.summary);
  assert.deepEqual(consolidateSuites(result.plugins).plugins, result.plugins);
});
