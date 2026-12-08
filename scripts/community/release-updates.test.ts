import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import editorial from "../../content/plugins/editorial.json";
import reviews from "../../data/candidates/reviews.json";
import snapshot from "../../data/observations/snapshot.json";
import { checkEditorial, compileCatalog } from "../data/catalog";
import { publicationEligibilityProblems } from "../data/publication-eligibility";
import type { Observations } from "../data/schema";
import { publicPlugin } from "../../src/data/public-catalog";
import { markSucceeded } from "../../src/server/catalog/releases";
import { catalogRelease, catalogReleaseState, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { pluginUpdates } from "../../src/server/community/schema";
import { database, closeDatabase } from "../../src/server/community/db";
import { assertTestEnvironment } from "./test-sessions";

const origin = assertTestEnvironment();
test("successful directory activation archives npm versions without a reader or sync worker", async () => {
  const seed = checkEditorial(editorial, reviews);
  const eligibleIds = new Set(seed.entries.filter(entry => entry.publicationStatus !== "published" || publicationEligibilityProblems([entry], snapshot as Observations).length === 0).map(entry => entry.id));
  const eligibleEntries = seed.entries.filter(entry => eligibleIds.has(entry.id));
  const eligibleReviews = seed.reviews.filter(review => !review.pluginId || eligibleIds.has(review.pluginId));
  const catalog = compileCatalog(eligibleEntries, eligibleReviews, snapshot as Observations, new Date().toISOString());
  const plugin = catalog.plugins.find(plugin => plugin.metrics.npm.state === "confirmed" && plugin.metrics.npm.version?.publishedAt && publicPlugin(plugin.id))!;
  const eventId = `version:${plugin.id}:${plugin.metrics.npm.version!.version}`;
  const id = "history-test-" + randomUUID();
  const db = database();
  const [previous] = await db.select().from(catalogReleaseState);
  const pkg: ReleaseInputPackage = {
    schemaVersion: 1, baselineReleaseId: null, generatedAt: new Date().toISOString(), sourceCommit: "a".repeat(40),
    editorial: eligibleEntries, reviews: eligibleReviews, groups: [], icons: { iconByPlugin: {}, authorLogos: {} }, assets: {},
    observation: { id: randomUUID(), snapshot: snapshot as Observations }, selected: { pluginRevisionIds: [], groupRevisionIds: [] },
    affectedPluginIds: [], dataFingerprint: "b".repeat(64),
  };
  try {
    await db.delete(pluginUpdates).where(eq(pluginUpdates.id, eventId));
    await db.insert(catalogReleaseState).values({ id: true }).onConflictDoNothing();
    await db.insert(catalogRelease).values({ id, sourceCommit: pkg.sourceCommit, dataFingerprint: pkg.dataFingerprint, inputPackage: pkg });
    assert.equal((await db.select().from(pluginUpdates).where(eq(pluginUpdates.id, eventId))).length, 0);
    await markSucceeded({ releaseId: id, buildDirectory: "/tmp/update-history-test", identity: {}, previousReleaseId: null, actorName: "history-test", action: "baseline" });
    assert.equal((await db.select().from(pluginUpdates).where(eq(pluginUpdates.id, eventId))).length, 1);
    assert.equal((await db.select().from(catalogRelease).where(eq(catalogRelease.id, id)))[0].status, "succeeded");
    const detailUrl = origin + "/updates/" + encodeURIComponent(eventId);
    assert.equal((await fetch(detailUrl)).status, 404, "archived updates have no public detail page");
    const historyUrl = origin + "/plugins/" + encodeURIComponent(plugin.id) + "/updates";
    assert.equal((await fetch(historyUrl)).status, 404);
  } finally {
    await db.delete(pluginUpdates).where(eq(pluginUpdates.id, eventId));
    if (previous) await db.update(catalogReleaseState).set(previous).where(eq(catalogReleaseState.id, true));
    else await db.delete(catalogReleaseState).where(eq(catalogReleaseState.id, true));
    await db.delete(catalogRelease).where(eq(catalogRelease.id, id));
    await closeCatalogDatabase(); await closeDatabase();
  }
});
