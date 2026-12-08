import assert from "node:assert/strict";
import { test } from "node:test";
import { groups as existing, plugins } from "./fixtures/directory";
import { consolidatePublicationUnits } from "../../src/lib/publication-units";
import { checkPublicationGranularity } from "./publication-granularity";

const old = existing.find(group => group.id === "dsh-web")!;
const fresh = { ...old, id: "new-suite" };

test("historical decisions are allowed only unchanged; new and edited groups require a decision", () => {
  assert.doesNotThrow(() => checkPublicationGranularity(existing));
  assert.throws(() => checkPublicationGranularity([fresh]), /未确认收录粒度/);
  assert.throws(() => checkPublicationGranularity([{ ...old, memberIds: [...old.memberIds, "new-child"] }]), /未确认收录粒度/);
  assert.throws(() => checkPublicationGranularity([{ ...old, reason: "changed" }]), /未确认收录粒度/);
});

test("suite decision requires a main plugin and installation evidence", () => {
  const suite = { ...fresh, publicationMode: "suite" as const, installationEvidence: "作者提供统一安装入口，成员通过主插件一起安装。" };
  assert.doesNotThrow(() => checkPublicationGranularity([suite]));
  assert.throws(() => checkPublicationGranularity([{ ...suite, parentPluginId: undefined }]), /主插件/);
  assert.throws(() => checkPublicationGranularity([{ ...suite, kind: "repository" }]), /主插件/);
  assert.throws(() => checkPublicationGranularity([{ ...suite, installationEvidence: " " }]), /安装依据/);
  assert.doesNotThrow(() => checkPublicationGranularity([{ ...fresh, publicationMode: "independent", installationEvidence: "作者文档为每个插件提供独立安装命令和独立使用说明。" }]));
});

test("generic suite consolidation counts once, keeps standalone entries and redirects members", () => {
  const group = { ...old, publicationMode: "suite" as const };
  const result = consolidatePublicationUnits(plugins, [group]);
  assert.equal(result.plugins.length, plugins.length - old.memberIds.length);
  assert.equal(result.membersBySuite.get(old.parentPluginId!)?.length, old.memberIds.length);
  assert.ok(result.plugins.some(plugin => plugin.id === old.standaloneIds![0]));
  for (const id of old.memberIds) assert.equal(result.redirects.get(id), old.parentPluginId);
  const member = plugins.find(plugin => plugin.id === old.memberIds[0])!;
  assert.ok(result.plugins.find(plugin => plugin.id === old.parentPluginId)?.aliases.includes(member.name));
  assert.equal(consolidatePublicationUnits(plugins, [{ ...group, publicationMode: "independent" }]).plugins.length, plugins.length);
});

test("unpublished parent and members never appear through consolidation", () => {
  const group = { ...old, publicationMode: "suite" as const };
  const onlyParent = plugins.filter(plugin => plugin.id === old.parentPluginId);
  assert.equal(consolidatePublicationUnits(onlyParent, [group]).membersBySuite.get(old.parentPluginId!)?.length, 0);
  const withoutParent = plugins.filter(plugin => plugin.id !== old.parentPluginId);
  assert.equal(consolidatePublicationUnits(withoutParent, [group]).redirects.size, 0);
});
