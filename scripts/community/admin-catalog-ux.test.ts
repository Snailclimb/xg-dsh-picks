import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import editorial from "../../content/plugins/editorial.json";
import { editorPayload, editorSnapshot } from "../../src/components/admin/plugin-editor-payload";
import type { AdminIdentity } from "../../src/server/admin/auth";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { saveGroupDraft, savePluginDraft } from "../../src/server/catalog/drafts";
import { catalogGroupRevision, catalogPlugin, catalogPluginRevision, catalogRelease, catalogReleaseState, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import { getGroup, getPlugin, listGroups, listPlugins } from "../../src/server/catalog/store";
import { assertTestEnvironment } from "./test-sessions";

assertTestEnvironment();
after(closeCatalogDatabase);

test("catalog cards search content and partial edits preserve installation, mapping and concurrent changes", async () => {
  const db = catalogDatabase();
  assert.equal((await db.select().from(catalogReleaseState)).length, 0, "requires an unused isolated catalog");
  const releaseId = "ux-" + randomUUID();
  const entry = { ...editorial[0], id: "ux-catalog-plugin", name: "中文插件名称", author: "独特作者", summary: "独特摘要描述", tags: ["独特标签", "桌面工具"] };
  const fields = Object.fromEntries(Object.entries(entry).filter(([key]) => !["id", "candidateId", "publicationStatus", "verification", "mapping"].includes(key)));
  const pkg = { editorial: [entry], groups: [], icons: { version: 1, icons: {}, authorLogos: {} } } as unknown as ReleaseInputPackage;
  const actor = { id: randomUUID(), username: "ux-test", role: "admin" } as AdminIdentity;
  try {
    await db.insert(catalogRelease).values({ id: releaseId, sourceCommit: "a".repeat(40), dataFingerprint: "b".repeat(64), status: "succeeded", inputPackage: pkg });
    await db.insert(catalogReleaseState).values({ id: true, activeReleaseId: releaseId });
    await db.insert(catalogPlugin).values({ id: entry.id });
    await db.insert(catalogPluginRevision).values({ pluginId: entry.id, baselineReleaseId: releaseId, version: 1, fields, mapping: entry.mapping, icon: { kind: "icon", key: "plugin" } });
    for (const q of [entry.name, entry.author, entry.summary, entry.tags[0]]) {
      const result = await listPlugins({ q });
      assert.equal(result.total, 1, q);
      assert.equal(result.items[0].summary, entry.summary);
      assert.deepEqual(result.items[0].tags, entry.tags);
    }
    assert.equal((await listPlugins({ q: "不存在的文字" })).total, 0);
    assert.equal((await listPlugins({ cursor: "zzzz" })).items.length, 0);
    const saved = editorSnapshot(fields, entry.mapping, { kind: "icon", key: "plugin" });
    const edited = structuredClone(saved);
    edited.fields.summary = "仅修改摘要，保留安装和来源。";
    const payload = editorPayload(edited, saved);
    assert.deepEqual(Object.keys(payload), ["fields"]);
    assert.deepEqual(Object.keys(payload.fields), ["summary"]);
    const result = await savePluginDraft(entry.id, { version: 1, ...payload, status: "editing" }, actor);
    assert.equal(result.version, 2);
    const current = (await getPlugin(entry.id))!.active!;
    assert.deepEqual(current.mapping, entry.mapping);
    assert.deepEqual(current.fields.install, fields.install);
    assert.deepEqual(current.fields.tags, entry.tags);
    assert.equal(current.fields.summary, edited.fields.summary);
    const destination = entry.category === "office" ? "writing" : "office";
    const beforeMove = await listPlugins({ category: entry.category, q: entry.name, limit: 1 });
    assert.equal(beforeMove.categoryCounts[entry.category], 1);
    assert.equal(beforeMove.items[0]?.id, entry.id);
    const recategorized = await savePluginDraft(entry.id, { version: result.version, fields: { category: destination }, status: "editing" }, actor);
    assert.equal(recategorized.fields.summary, edited.fields.summary);
    assert.deepEqual(recategorized.fields.install, fields.install);
    assert.equal((await listPlugins({ category: entry.category })).total, 0);
    assert.equal((await listPlugins({ category: destination, cursor: "zzzz" })).items.length, 0);
    const afterMove = await listPlugins({ category: destination, q: entry.tags[0] });
    assert.equal(afterMove.items[0]?.id, entry.id);
    assert.equal(afterMove.categoryCounts[destination], 1);
    assert.equal((await getPlugin(entry.id))?.baseline?.category, entry.category);
    const group = { id: "ux-group", name: "可搜索分组", kind: "repository", publicationMode: "independent", installationEvidence: "各插件有独立安装入口。", memberIds: [entry.id], sources: ["https://github.com/example/repo/blob/" + "a".repeat(40) + "/README.md"], reason: "独立安装的插件集合。" };
    const created = await saveGroupDraft(group.id, { version: 0, fields: group, status: "ready" }, actor);
    assert.equal(created.version, 1);
    const listed = await listGroups({ q: group.name });
    assert.deepEqual(listed.items[0].memberIds, [entry.id]);
    assert.equal(listed.items[0].publicationMode, "independent");
    assert.equal((await listGroups({ cursor: "zzzz" })).items.length, 0);
    await assert.rejects(saveGroupDraft(group.id, { version: 1, fields: { ...group, publicationMode: "suite" }, status: "ready" }, actor));
    assert.deepEqual((await getGroup(group.id)).active?.fields, group);
    await assert.rejects(savePluginDraft(entry.id, { version: 1, fields: { summary: "过期写入" } }, actor), (error: { code?: string }) => error.code === "REVISION_CONFLICT");
  } finally {
    await db.delete(catalogGroupRevision).where(eq(catalogGroupRevision.groupId, "ux-group"));
    await db.delete(catalogPlugin).where(eq(catalogPlugin.id, entry.id));
    await db.delete(catalogReleaseState).where(eq(catalogReleaseState.activeReleaseId, releaseId));
    await db.delete(catalogRelease).where(eq(catalogRelease.id, releaseId));
  }
});
