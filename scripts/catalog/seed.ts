import { defaultCategories } from "../../src/data/category-ids";
import { assertCatalogCategories } from "../../src/server/catalog/category-validation";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { checkEditorial, checkObservations, compileCatalog, published } from "../data/catalog";
import { checkDirectoryGroups } from "../data/groups";
import { checkPluginIcons } from "../data/icons";
import { directoryGroups, editorialRecord, review as reviewSchema, type Editorial, type Observations, type Review } from "../data/schema";
import { assertPublicationEligibility } from "../data/publication-eligibility";
import { projectRoot, readJson } from "../data/storage";
import { generatedIconManifest } from "../../src/data/plugin-icons";
import { canonicalJson, dataVersion } from "../../src/server/preview-version";
import { catalogDatabase, closeCatalogDatabase } from "../../src/server/catalog/db";
import { catalogDbEnabled, runtimeCatalogEnabled } from "../../src/server/catalog/config";
import { recordAudit } from "../../src/server/admin/audit";
import { baselineIcon } from "../../src/server/catalog/icons";
import { tryCatalogTransactionLock } from "../../src/server/catalog/lock";
import { materializeIconFor, materializeManifest } from "../../src/server/catalog/materialize";
import { materializePublicRelease } from "../../src/server/catalog/public-release";
import { activeBaseline } from "../../src/server/catalog/store";
import {
  catalogCandidate,
  catalogDiscoveryState,
  catalogErasedIdentity,
  catalogObservation,
  catalogPlugin,
  catalogPluginRevision,
  catalogRelease,
  catalogReleaseState,
  catalogReview,
  catalogSeedImport,
  type ReleaseInputPackage,
} from "../../src/server/catalog/schema";
import { candidateIdentityKey } from "../../src/server/catalog/validation";

type SeedFile = { editorial: Editorial[]; reviews: Review[]; groups: ReturnType<typeof directoryGroups.parse>; snapshot: Observations; queue: { items: unknown[]; queries: Record<string, unknown> } };
type BaselineExport = { format: 1; releaseId: string; inputPackage: ReleaseInputPackage; erasedDigests: string[] };

function manifestHash(files: SeedFile, commit: string) {
  return createHash("sha256").update(JSON.stringify(canonicalJson({ ...files, commit }))).digest("hex");
}

export function seedFingerprint(files: SeedFile) {
  const { entries, reviews } = checkEditorial(files.editorial, files.reviews);
  assertCatalogCategories(entries, defaultCategories);
  const catalog = compileCatalog(entries, reviews, files.snapshot, "2026-01-01T00:00:00.000Z");
  const groups = directoryGroups.parse(files.groups);
  checkDirectoryGroups(groups, published(entries));
  return dataVersion(catalog.plugins, groups, catalog.plugins.map((plugin) => materializeIconFor(plugin, generatedIconManifest)));
}

async function baselineAssets() {
  const assets: ReleaseInputPackage["assets"] = {};
  for (const [id, logo] of Object.entries(generatedIconManifest.authorLogos)) {
    const file = join(projectRoot, "public", logo.path.replace(/^\//, ""));
    const bytes = await readFile(file);
    const info = await sharp(bytes).metadata();
    assets[logo.path] = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      path: logo.path,
      contentType: logo.path.endsWith(".png") ? "image/png" : "image/webp",
      bytesBase64: bytes.toString("base64"),
      width: info.width ?? 128,
      height: info.height ?? 128,
    };
    void id;
  }
  return assets;
}

function commitDate(commit: string) {
  try {
    return new Date(execFileSync("git", ["show", "-s", "--format=%cI", commit], { cwd: projectRoot, encoding: "utf8" }).trim()).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function stripWorkflow(entry: Editorial) {
  const { id: _id, candidateId: _candidateId, publicationStatus: _publicationStatus, verification: _verification, mapping: _mapping, ...fields } = entry;
  return fields;
}

function assertDbModes() {
  if (!catalogDbEnabled() || !runtimeCatalogEnabled()) throw new Error("SEED_DB_MODES_REQUIRED");
}

function validatePackage(pkg: ReleaseInputPackage) {
  if (pkg.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(pkg.sourceCommit) || !Number.isFinite(Date.parse(pkg.generatedAt))) {
    throw new Error("SEED_RELEASE_PACKAGE_INVALID");
  }
  const { entries, reviews } = checkEditorial(pkg.editorial, pkg.reviews);
  const snapshot = checkObservations(pkg.observation.snapshot);
  const groups = directoryGroups.parse(pkg.groups);
  assertPublicationEligibility(entries, snapshot);
  const { plugins } = materializePublicRelease(pkg, pkg.dataFingerprint);
  return { entries, reviews, snapshot, groups, plugins };
}

async function main() {
  const { values } = parseArgs({ options: {
    commit: { type: "string" },
    "expect-fingerprint": { type: "string" },
    "export-active": { type: "string" },
    "release-package": { type: "string" },
    "expect-sha256": { type: "string" },
  } });
  if (values["export-active"]) {
    assertDbModes();
    if (Object.keys(values).length !== 1) throw new Error("SEED_EXPORT_OPTION_CONFLICT");
    const { baseline, erasedDigests } = await catalogDatabase().transaction(async tx => ({
      baseline: await activeBaseline(tx),
      erasedDigests: (await tx.select().from(catalogErasedIdentity).orderBy(catalogErasedIdentity.digest)).map(row => row.digest),
    }), {
      accessMode: "read only", isolationLevel: "repeatable read",
    });
    if (!baseline || baseline.release.status !== "succeeded") throw new Error("ACTIVE_RELEASE_REQUIRED");
    const { release, pkg } = baseline;
    if (release.dataFingerprint !== pkg.dataFingerprint || release.sourceCommit !== pkg.sourceCommit) {
      throw new Error("SEED_RELEASE_PACKAGE_MISMATCH");
    }
    validatePackage(pkg);
    const bundle: BaselineExport = { format: 1, releaseId: release.id, inputPackage: pkg, erasedDigests };
    const raw = JSON.stringify(bundle);
    await writeFile(values["export-active"], raw, { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ releaseId: release.id, fingerprint: pkg.dataFingerprint, sha256: createHash("sha256").update(raw).digest("hex") }, null, 2));
    return;
  }
  let imported: BaselineExport | undefined;
  let packageHash: string | undefined;
  if (values["release-package"]) {
    assertDbModes();
    if (values.commit) throw new Error("SEED_PACKAGE_COMMIT_CONFLICT");
    const expectedHash = values["expect-sha256"]?.trim();
    if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error("SEED_PACKAGE_SHA256_REQUIRED");
    const raw = await readFile(values["release-package"]);
    packageHash = createHash("sha256").update(raw).digest("hex");
    if (packageHash !== expectedHash) throw new Error("SEED_PACKAGE_SHA256_MISMATCH");
    imported = JSON.parse(raw.toString("utf8"));
    if (imported?.format !== 1 || typeof imported.releaseId !== "string" || !imported.releaseId || !imported.inputPackage ||
        !Array.isArray(imported.erasedDigests) || imported.erasedDigests.some(digest => typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))) {
      throw new Error("SEED_RELEASE_PACKAGE_INVALID");
    }
  } else if (values["expect-sha256"]) {
    throw new Error("SEED_PACKAGE_REQUIRED");
  }
  const pkg = imported?.inputPackage;
  const validated = pkg && validatePackage(pkg);
  const commit = imported ? pkg?.sourceCommit : values.commit?.trim();
  if (!commit || !/^[a-f0-9]{40}$/.test(commit)) throw new Error("SEED_COMMIT_REQUIRED：--commit 必须是完整的 40 位 Git 提交");
  if (!pkg) try {
    execFileSync("git", ["cat-file", "-e", commit + "^{commit}"], { cwd: projectRoot, stdio: "ignore" });
  } catch {
    throw new Error("SEED_COMMIT_NOT_FOUND");
  }

  const editorial = validated?.entries ?? editorialRecord.array().parse(await readJson(join(projectRoot, "content/plugins/editorial.json")));
  const reviews = validated?.reviews ?? reviewSchema.array().parse(await readJson(join(projectRoot, "data/candidates/reviews.json")));
  const groups = validated?.groups ?? directoryGroups.parse(await readJson(join(projectRoot, "content/plugins/groups.json")));
  const snapshot = validated?.snapshot ?? checkObservations(await readJson(join(projectRoot, "data/observations/snapshot.json")));
  if (!pkg) assertPublicationEligibility(editorial, snapshot);
  let queue = { items: [] as unknown[], queries: {} as Record<string, unknown> };
  if (!pkg) try {
    const raw = await readJson(join(projectRoot, "data/candidates/queue.json")) as { items?: unknown[]; queries?: Record<string, unknown> };
    queue = { items: Array.isArray(raw.items) ? raw.items : [], queries: raw.queries && typeof raw.queries === "object" ? raw.queries : {} };
  } catch {
    // The queue is gitignored; reviews remain the migration source.
  }
  const files: SeedFile = { editorial, reviews, groups, snapshot, queue };
  const hash = packageHash ?? manifestHash(files, commit);
  const fingerprint = pkg?.dataFingerprint ?? seedFingerprint(files);
  if (values["expect-fingerprint"] && values["expect-fingerprint"] !== fingerprint) {
    throw new Error("SEED_FINGERPRINT_MISMATCH：" + fingerprint);
  }
  const baselineId = "rel-baseline-" + hash.slice(0, 12);
  const generatedAt = pkg?.generatedAt ?? commitDate(commit);
  const assets = pkg?.assets ?? await baselineAssets();
  const manifest = pkg?.icons ?? materializeManifest(generatedIconManifest);
  if (!pkg) checkPluginIcons(published(editorial), projectRoot, manifest);

  await catalogDatabase().transaction(async (tx) => {
    if (!(await tryCatalogTransactionLock(tx))) throw new Error("SEED_BUSY：发布锁被占用");
    const previous = await tx.select().from(catalogSeedImport).where(sql`${catalogSeedImport.manifestHash} = ${hash}`).limit(1);
    if (previous[0]) {
      console.log(JSON.stringify({ imported: false, reason: "ALREADY_IMPORTED", fingerprint, baselineId, counts: previous[0].counts }, null, 2));
      return;
    }
    const any = await tx.select({ id: catalogSeedImport.id }).from(catalogSeedImport).limit(1);
    if (any.length) throw new Error("SEED_DIFFERENT_MANIFEST：已导入过不同清单，请先导出并核对，禁止覆盖草稿和审核");
    if ((await tx.select({ id: catalogRelease.id }).from(catalogRelease).limit(1)).length ||
        (await tx.select({ id: catalogPlugin.id }).from(catalogPlugin).limit(1)).length ||
        (await tx.select({ id: catalogCandidate.candidateId }).from(catalogCandidate).limit(1)).length) {
      throw new Error("SEED_CATALOG_NOT_EMPTY");
    }
    if (imported?.erasedDigests.length) {
      await tx.insert(catalogErasedIdentity).values(imported.erasedDigests.map(digest => ({ digest }))).onConflictDoNothing();
    }

    // Candidates and their review history.
    const byCandidate = new Map<string, Review[]>();
    for (const review of reviews) {
      const rows = byCandidate.get(review.candidateId) ?? [];
      rows.push(review);
      byCandidate.set(review.candidateId, rows);
    }
    const queueItems = new Map<string, Record<string, unknown>>();
    for (const item of queue.items) {
      if (item && typeof item === "object" && typeof (item as { candidateId?: unknown }).candidateId === "string") {
        queueItems.set((item as { candidateId: string }).candidateId, item as Record<string, unknown>);
      }
    }
    const editorialByCandidate = new Map(editorial.map((entry) => [entry.candidateId, entry]));
    const importedIdentityKeys = new Set<string>();
    let candidateCount = 0;
    let reviewCount = 0;
    for (const [candidateId, rows] of byCandidate) {
      const latest = rows.at(-1)!;
      const queued = queueItems.get(candidateId);
      const origins: unknown[] = Array.isArray(queued?.origins) ? queued!.origins as unknown[] : [];
      if (!origins.length) {
        const npmPackage = latest.npmPackage;
        const sourceUrl = latest.identity.repositoryUrl ?? (npmPackage ? "https://registry.npmjs.org/" + npmPackage : null);
        if (sourceUrl) {
          origins.push({
            source: latest.identity.repositoryUrl ? "submission" : "npm",
            sourceUrl,
            query: null,
            discoveredAt: generatedAt,
            npmPackage: npmPackage ?? null,
          });
        }
      }
      const identityKey = candidateIdentityKey(latest.identity, latest.npmPackage ? [latest.npmPackage] : []);
      // Preserve historical candidate IDs even when their reviewed identities match.
      const duplicateIdentity = imported && identityKey && importedIdentityKeys.has(identityKey);
      if (imported && identityKey) importedIdentityKeys.add(identityKey);
      await tx.insert(catalogCandidate).values({
        candidateId,
        identity: latest.identity,
        identityKey: duplicateIdentity ? null : identityKey,
        npmPackages: latest.npmPackage ? [latest.npmPackage] : [],
        summary: typeof queued?.summary === "string" ? queued.summary.slice(0, 3000) : "",
        topics: Array.isArray(queued?.topics) ? queued!.topics as string[] : [],
        origins,
        status: latest.status,
        // The next review consumes the candidate's current version.
        version: rows.length + 1,
        pluginId: latest.pluginId,
        updatedAt: new Date(latest.reviewedAt + "T00:00:00.000Z"),
      }).onConflictDoNothing({ target: catalogCandidate.candidateId });
      candidateCount++;
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        const entry = editorialByCandidate.get(candidateId);
        await tx.insert(catalogReview).values({
          candidateId,
          version: index + 1,
          status: row.status,
          targetPluginId: row.status === "approved" ? row.pluginId : null,
          sourceMapping: row.status === "approved" && entry ? entry.mapping : null,
          reason: row.reason,
          actorType: "system",
          actorName: "seed",
          createdAt: new Date(row.reviewedAt + "T00:00:00.000Z"),
        }).onConflictDoNothing();
        reviewCount++;
      }
    }
    for (const [candidateId, item] of queueItems) {
      if (byCandidate.has(candidateId)) continue;
      const identity = item.identity as { repositoryUrl?: string | null; repoId?: number | null; subpath?: string };
      const parsed = {
        repositoryUrl: identity?.repositoryUrl ?? null,
        repoId: identity?.repoId ?? null,
        subpath: identity?.subpath ?? "",
      };
      await tx.insert(catalogCandidate).values({
        candidateId,
        identity: parsed,
        identityKey: candidateIdentityKey(parsed, Array.isArray(item.npmPackages) ? item.npmPackages as string[] : []),
        npmPackages: Array.isArray(item.npmPackages) ? item.npmPackages as string[] : [],
        summary: typeof item.summary === "string" ? item.summary.slice(0, 3000) : "",
        topics: Array.isArray(item.topics) ? item.topics as string[] : [],
        origins: Array.isArray(item.origins) ? item.origins : [],
        status: "pending",
        version: 1,
      }).onConflictDoNothing();
      candidateCount++;
    }

    if (imported) {
      for (const { candidateId, id, mapping } of editorialByCandidate.values()) {
        if (byCandidate.has(candidateId)) continue;
        // A release only carries effective approvals for published entries.
        // Keep the source ID for editing and re-reviewing unpublished entries.
        const identity = { repositoryUrl: mapping.repositoryUrl, repoId: mapping.repoId, subpath: mapping.subpath };
        const npmPackages = mapping.npm.name ? [mapping.npm.name] : [];
        const identityKey = candidateIdentityKey(identity, npmPackages);
        await tx.insert(catalogCandidate).values({
          candidateId,
          identity,
          identityKey: identityKey && importedIdentityKeys.has(identityKey) ? null : identityKey,
          npmPackages,
          status: "needs-info",
          pluginId: id,
          updatedAt: new Date(generatedAt),
        });
        if (identityKey) importedIdentityKeys.add(identityKey);
        candidateCount++;
      }
    }

    // Published editorial baseline.
    for (const entry of editorial) {
      await tx.insert(catalogPlugin).values({ id: entry.id }).onConflictDoNothing();
      await tx.insert(catalogPluginRevision).values({
        pluginId: entry.id,
        sourceCandidateId: imported || byCandidate.has(entry.candidateId) || queueItems.has(entry.candidateId) ? entry.candidateId : null,
        baselineReleaseId: baselineId,
        state: "published",
        version: 1,
        fields: stripWorkflow(entry),
        mapping: entry.mapping,
        icon: baselineIcon({ icons: manifest, assets } as ReleaseInputPackage, entry.id, entry.category),
        intent: entry.publicationStatus === "published" ? "publish" : "unpublish",
        publishedReleaseId: baselineId,
        editorName: "seed",
        createdAt: new Date(generatedAt),
        updatedAt: new Date(generatedAt),
      });
    }

    const plugins = validated?.plugins ?? compileCatalog(editorial, reviews, snapshot, generatedAt).plugins;
    const observationId = crypto.randomUUID();
    await tx.insert(catalogObservation).values({
      id: observationId,
      runId: "seed-" + hash.slice(0, 12),
      fingerprint: createHash("sha256").update(JSON.stringify(canonicalJson(snapshot))).digest("hex"),
      snapshot,
      capturedAt: new Date(generatedAt),
    });

    const baselinePackage: ReleaseInputPackage = {
      ...pkg,
      schemaVersion: 1,
      baselineReleaseId: null,
      generatedAt,
      sourceCommit: commit,
      editorial,
      reviews,
      groups,
      icons: manifest,
      assets,
      observation: { id: observationId, snapshot },
      selected: { pluginRevisionIds: [], groupRevisionIds: [] },
      affectedPluginIds: [],
      dataFingerprint: fingerprint,
    };
    delete baselinePackage.quickAction;
    await tx.insert(catalogRelease).values({
      id: baselineId,
      schemaVersion: 1,
      baselineReleaseId: null,
      sourceCommit: commit,
      dataFingerprint: fingerprint,
      inputPackage: baselinePackage,
      affectedPluginIds: [],
      status: "frozen",
      note: imported ? "来自已验证目录发布 " + imported.releaseId : "从文件快照导入的目录基线",
      operatorName: "seed",
      createdAt: new Date(generatedAt),
      updatedAt: new Date(generatedAt),
    });
    await tx.insert(catalogReleaseState).values({ id: true }).onConflictDoNothing();
    await tx.insert(catalogDiscoveryState).values({
      id: true,
      observationId,
      cursor: queue.queries,
      revision: 1,
    }).onConflictDoUpdate({
      target: catalogDiscoveryState.id,
      set: { observationId, cursor: queue.queries, revision: sql`${catalogDiscoveryState.revision} + 1`, updatedAt: new Date() },
    });
    const counts = {
      candidates: candidateCount,
      reviews: reviewCount,
      plugins: plugins.length,
      groups: groups.length,
      observations: 1,
    };
    await tx.insert(catalogSeedImport).values({ manifestHash: hash, dataFingerprint: fingerprint, counts });
    await recordAudit({
      actor: { type: "system", name: "seed" },
      action: "catalog.seed",
      targetType: "release",
      targetId: baselineId,
      result: "success",
      detail: { fingerprint, counts, commit, ...(imported && { sourceReleaseId: imported.releaseId, sha256: packageHash }) },
    }, tx);
    console.log(JSON.stringify({
      imported: true,
      fingerprint,
      baselineId,
      counts,
    }, null, 2));
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "SEED_FAILED");
  process.exitCode = 1;
}).finally(async () => {
  await closeCatalogDatabase().catch(() => undefined);
});
