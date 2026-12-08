import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import editorial from "../../content/plugins/editorial.json";
import reviews from "../../data/candidates/reviews.json";
import snapshot from "../../data/observations/snapshot.json";
import { checkEditorial, publishCatalog } from "./catalog";
import { checkObservations } from "./catalog";
import { shanghaiDay } from "../../src/lib/collection-date";

test("publication dates use the Shanghai day", () => {
  assert.equal(shanghaiDay("2026-11-16T16:00:00Z"), "2026-11-17");
  assert.equal(shanghaiDay("2026-11-16T15:59:59Z"), "2026-11-16");
});

test("file publication freezes dates across edits, metrics, unpublish and republish", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catalog-dates-"));
  try {
    const path = join(dir, "catalog.json"), source = join(dir, "editorial.json");
    const seed = checkEditorial(editorial, reviews);
    const observation = checkObservations(snapshot);
    const entries = [{ ...seed.entries[0], addedAt: undefined as string | undefined }];
    const first = await publishCatalog(path, entries, seed.reviews, observation, source);
    assert.equal(first.plugins[0].addedAt, shanghaiDay(first.generatedAt));
    const updated = entries.map(entry => ({ ...entry, addedAt: "2099-01-01", sourceCheckedAt: "2026-11-16" }));
    const laterReviews = seed.reviews.map(review => ({ ...review, reviewedAt: "2026-11-16" }));
    const refreshed = structuredClone(observation);
    const repo = refreshed.repositories[String(entries[0].mapping.repoId)]?.repository;
    if (repo?.value) repo.value.stars += 1000;
    const second = await publishCatalog(path, updated, laterReviews, refreshed, source);
    assert.equal(second.plugins[0].addedAt, first.plugins[0].addedAt);
    const frozen = JSON.parse(await readFile(source, "utf8"));
    await publishCatalog(path, frozen.map((entry: typeof entries[number]) => ({ ...entry, publicationStatus: "unpublished" })), laterReviews, observation, source);
    const hidden = JSON.parse(await readFile(source, "utf8"));
    const restored = await publishCatalog(path, hidden.map((entry: typeof entries[number]) => ({ ...entry, publicationStatus: "published" })), laterReviews, observation, source);
    assert.equal(restored.plugins[0].addedAt, first.plugins[0].addedAt);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
