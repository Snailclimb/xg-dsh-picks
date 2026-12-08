import { assertPublicationEligibility } from "../data/publication-eligibility";
import { assertCatalogCategories, categoryDefinitions, categoryProblems, registryFromPackage } from "../../src/server/catalog/category-validation";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, realpath, readdir, rm, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { desc, eq } from "drizzle-orm";
import { compileCatalog } from "../data/catalog";
import { materializeAuthorAvatars } from "../data/avatar-collection";
import { directoryGroups, editorialRecord, type Observations } from "../data/schema";
import { run } from "../data/preview";
import { projectRoot } from "../data/storage";
import { catalogMode, runtimeCatalogEnabled } from "../../src/server/catalog/config";
import { catalogDatabase, catalogPool, closeCatalogDatabase } from "../../src/server/catalog/db";
import { acquireCatalogSessionLock, releaseCatalogSessionLock } from "../../src/server/catalog/lock";
import { materializeIconFor, materializeManifest } from "../../src/server/catalog/materialize";
import { catalogRelease, type ReleaseInputPackage } from "../../src/server/catalog/schema";
import {
  authorizeCli,
  clearIntent,
  markFailed,
  markRolledBack,
  markSucceeded,
  publishDataRelease,
  rollbackDataRelease,
  releaseState,
  setIntent,
  verifyCommit,
} from "../../src/server/catalog/releases";
import { loadRelease } from "../../src/server/catalog/releases";
import { dataVersion } from "../../src/server/preview-version";
import {
  ensureFreshDirectory,
  host,
  listeners,
  loopbackPort,
  nextCli,
  pruneBuilds,
  readReleaseIdentity,
  readState,
  sameProcess,
  startBuild,
  stopBuild,
  waitForHealth,
  writeState,
  type ActiveState,
  type HealthExpectation,
} from "./state";

const forbiddenPort = 3213;

function fail(message: string, code = 1): never {
  const error = new Error(message);
  (error as Error & { exitCode?: number }).exitCode = code;
  throw error;
}

function portValue(raw: string | undefined) {
  if (!raw) fail("PORT_REQUIRED：必须显式指定 --port（阶段 2 使用 3224）");
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail("INVALID_PORT");
  if (port === forbiddenPort) fail("FORBIDDEN_PORT：CLI 不允许触碰 3213");
  return port;
}

function stateRootValue(raw: string | undefined) {
  if (!raw) fail("STATE_ROOT_REQUIRED：必须显式指定 --state-root");
  const root = resolve(raw);
  if (!isAbsolute(root)) fail("INVALID_STATE_ROOT");
  if (root.includes(join(".cache", "data", "preview"))) fail("STATE_ROOT_CONFLICT：状态根不能与阶段 1 预览共用");
  return root;
}

async function managedBuildRoot(path: string) {
  const root = resolve(path);
  if (root.includes(join(".cache", "data", "preview"))) fail("BUILD_ROOT_CONFLICT");
  await mkdir(root, { recursive: true });
  const canonical = await realpath(root);
  if (canonical.includes(join(".cache", "data", "preview"))) fail("BUILD_ROOT_CONFLICT");
  return canonical;
}

function writeJson(path: string, value: unknown) {
  return writeFile(path, JSON.stringify(value, null, 2) + "\n");
}

function expectation(release: typeof catalogRelease.$inferSelect): HealthExpectation {
  const pkg = release.inputPackage;
  const editorial = editorialRecord.array().parse(pkg.editorial);
  const affected = new Set(pkg.affectedPluginIds);
  const published = editorial.filter((entry) => entry.publicationStatus === "published");
  const affectedPublished = published.filter((entry) => affected.has(entry.id)).map((entry) => entry.id);
  const unpublishedIds = editorial.filter((entry) => entry.publicationStatus === "unpublished" && affected.has(entry.id)).map((entry) => entry.id);
  const groups = directoryGroups.parse(pkg.groups);
  const includeAllGroups = pkg.selected.groupRevisionIds.length > 0 || affectedPublished.length === 0;
  const groupChecks = groups.flatMap((group) => {
    const member = [...(group.parentPluginId ? [group.parentPluginId] : []), ...group.memberIds].find((id) =>
      published.some((entry) => entry.id === id));
    const touched = affected.has(group.parentPluginId ?? "") || group.memberIds.some((id) => affected.has(id));
    return member && (touched || includeAllGroups) ? [{ name: group.name, memberId: member }] : [];
  }).slice(0, includeAllGroups ? (pkg.selected.groupRevisionIds.length > 0 ? undefined : 2) : undefined);
  const publishedIds = [...new Set([
    ...(affectedPublished.length ? affectedPublished : published.slice(0, 3).map((entry) => entry.id)),
    ...groupChecks.map((check) => check.memberId),
  ])];
  return {
    fingerprint: release.dataFingerprint,
    releaseId: release.id,
    sourceCommit: release.sourceCommit,
    publishedIds,
    unpublishedIds,
    groupChecks,
    assets: Object.values(pkg.assets ?? {}).map((asset) => ({ path: asset.path, sha256: asset.sha256, contentType: asset.contentType })),
  };
}

async function writeGenerated(release: typeof catalogRelease.$inferSelect, directory: string) {
  const pkg: ReleaseInputPackage = release.inputPackage;
  const editorial = editorialRecord.array().parse(pkg.editorial);
  const registry = categoryDefinitions.parse(registryFromPackage(pkg));
  if (categoryProblems(registry).length) fail("INVALID_CATEGORY_REGISTRY：分类定义无效");
  assertCatalogCategories(editorial, registry);
  const reviews = pkg.reviews;
  const snapshot = pkg.observation.snapshot as Observations;
  assertPublicationEligibility(editorial, snapshot);
  const catalog = compileCatalog(editorial, reviews, snapshot, pkg.generatedAt);
  const groups = directoryGroups.parse(pkg.groups);
  const manifest = materializeManifest(pkg.icons);
  const fingerprint = dataVersion(catalog.plugins, groups, catalog.plugins.map((plugin) => materializeIconFor(plugin, manifest)), pkg.categories);
  if (fingerprint !== pkg.dataFingerprint || fingerprint !== release.dataFingerprint) {
    fail("FINGERPRINT_MISMATCH：冻结输入与材料化结果不一致");
  }

  await mkdir(join(directory, "content/plugins"), { recursive: true });
  await mkdir(join(directory, "src/data/generated"), { recursive: true });
  await mkdir(join(directory, "public/plugin-icons"), { recursive: true });
  // The public build must not carry candidate records or private review notes.
  await rm(join(directory, "content/plugins/editorial.json"), { force: true });
  await rm(join(directory, "data/candidates/reviews.json"), { force: true });
  await rm(join(directory, "data/candidates/queue.json"), { force: true });
  await writeJson(join(directory, "content/plugins/groups.json"), groups);
  await writeJson(join(directory, "src/data/generated/catalog.json"), catalog);
  await writeJson(join(directory, "src/data/generated/categories.json"), pkg.categories ?? null);
  await writeJson(join(directory, "src/data/generated/plugin-icons.json"), manifest);
  await materializeAuthorAvatars({ ...snapshot, authorAvatars: { ...snapshot.authorAvatars, ...pkg.authorAvatars } }, directory);
  await writeJson(join(directory, "src/data/generated/release.json"), {
    releaseId: release.id,
    sourceCommit: release.sourceCommit,
    dataFingerprint: fingerprint,
    generatedAt: pkg.generatedAt,
  });

  for (const [path, asset] of Object.entries(pkg.assets ?? {})) {
    if (!/^\/plugin-icons\/[a-z0-9-]+\.[a-f0-9]{8}\.(?:png|webp)$/.test(path)) fail("UNSAFE_ASSET_PATH");
    const bytes = Buffer.from(asset.bytesBase64, "base64");
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (sha !== asset.sha256) fail("ASSET_HASH_MISMATCH：" + path);
    if (bytes.byteLength > 24 * 1024) fail("ASSET_TOO_LARGE：" + path);
    await writeFile(join(directory, "public", path.replace(/^\//, "")), bytes, { mode: 0o644 });
  }
  return { fingerprint, catalog };
}

/**
 * The public build copy carries the source tree so Next can compile it, but the
 * source tests import private review files that are deliberately removed from
 * the release package. Drop every known test/spec file in the build copy only;
 * the working repository keeps them for typecheck and test runs.
 */
async function removeSourceTests(directory: string) {
  const entries = await readdir(directory, { recursive: true });
  for (const relative of entries) {
    if (!/(?:\.(?:test|spec|fixture|browser)|-test-fixture)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(relative)) continue;
    await rm(join(directory, relative), { force: true }).catch(() => undefined);
  }
}

async function buildDirectoryFor(buildRoot: string, releaseId: string) {
  const base = join(buildRoot, releaseId);
  try {
    await stat(base);
    // A failed attempt may have left files that are hard to unlink. Retry the
    // same release in a sibling directory instead of reusing a partial tree.
    return join(buildRoot, releaseId + "-retry-" + Date.now());
  } catch {
    return base;
  }
}

async function copyModules(directory: string) {
  const source = join(projectRoot, "node_modules");
  await cp(source, join(directory, "node_modules"), {
    recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
  });
}

async function buildRelease(release: typeof catalogRelease.$inferSelect, stateRoot: string, buildRoot: string) {
  verifyCommit(release.sourceCommit);
  const directory = await buildDirectoryFor(buildRoot, release.id);
  await ensureFreshDirectory(directory);
  const tar = join(stateRoot, "tmp", release.id + ".tar");
  await mkdir(join(stateRoot, "tmp"), { recursive: true });
  try {
    execFileSync("git", ["archive", "--format=tar", "--output=" + tar, release.sourceCommit], {
      cwd: projectRoot, stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    fail("SOURCE_ARCHIVE_FAILED");
  }
  const extraction = await run("tar", ["-xf", tar, "-C", directory], projectRoot, 45_000, { PATH: process.env.PATH });
  if (extraction.code !== 0) fail("SOURCE_EXTRACTION_FAILED");
  if (release.inputPackage.categories && !await stat(join(directory, "src/data/generated/categories.json")).catch(() => null)) {
    fail("CATEGORY_SOURCE_REQUIRED：该提交不支持发布自定义分类");
  }
  await removeSourceTests(directory);
  await writeGenerated(release, directory);
  await copyModules(directory);
  const build = await run(process.execPath, [nextCli(directory), "build"], directory, 180_000, {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR ?? "/tmp", NEXT_TELEMETRY_DISABLED: "1", TZ: "Asia/Shanghai",
  }, true);
  if (build.code !== 0) {
    await mkdir(join(stateRoot, "logs"), { recursive: true, mode: 0o700 });
    await writeFile(join(stateRoot, "logs", release.id + "-build.log"), build.output + "\n" + build.stderr, { mode: 0o600 });
    fail("BUILD_FAILED");
  }
  const identity = await readReleaseIdentity(directory);
  if (identity.releaseId !== release.id || identity.sourceCommit !== release.sourceCommit ||
      identity.dataFingerprint !== release.dataFingerprint) fail("BUILD_IDENTITY_MISMATCH");
  return { directory: await realpath(directory), identity };
}

function siteEnv() {
  // Pass only public runtime settings. The archived release identity remains
  // the source of the repository mapping in the public process.
  return {
    DATABASE_URL: process.env.DATABASE_URL,
    PUBLIC_REPOSITORY_METRICS_ENABLED: process.env.PUBLIC_REPOSITORY_METRICS_ENABLED,
    BETTER_AUTH_SECRET: process.env.CATALOG_PREVIEW_AUTH_SECRET ??
      process.env.BETTER_AUTH_SECRET ??
      "dsh-stage2-isolated-preview-synthetic-auth-secret",
    WECHAT_LOGIN_ENABLED: "0",
  };
}

async function stageHealth(directory: string, release: typeof catalogRelease.$inferSelect) {
  const port = await loopbackPort();
  const proc = await startBuild({ directory, port, env: siteEnv() });
  try {
    await waitForHealth(port, expectation(release));
  } finally {
    await stopBuild(proc, port);
  }
}

async function restartOld(state: Awaited<ReturnType<typeof readState>>, port: number) {
  if (!state.active) return null;
  const release = await loadRelease(state.active.releaseId);
  if (!release) fail("PREVIOUS_RELEASE_MISSING");
  const proc = await startBuild({ directory: state.active.directory, port, env: siteEnv() });
  await waitForHealth(port, expectation(release));
  return { ...state.active, pid: proc.pid, started: proc.started };
}

async function switchTo(input: {
  release: typeof catalogRelease.$inferSelect;
  directory: string;
  port: number;
  stateRoot: string;
  buildRoot: string;
}) {
  const state = await readState(input.stateRoot);
  if (state.active) {
    // A state root is bound to one fixed host/port/build root. Reusing it for
    // another port must never stop the managed process by accident.
    if (state.port !== input.port || state.host !== host) fail("STATE_TARGET_MISMATCH");
    if (state.buildRoot && await realpath(state.buildRoot) !== input.buildRoot) fail("STATE_BUILD_ROOT_MISMATCH");
  }
  const pids = listeners(input.port);
  if (pids.length) {
    if (!state.active || pids.length !== 1 || pids[0] !== state.active.pid || !sameProcess(state.active)) {
      fail("PORT_NOT_MANAGED：目标端口已有非本任务进程，拒绝切换");
    }
    await stopBuild(state.active, input.port);
  } else if (state.active && sameProcess(state.active)) {
    await stopBuild(state.active, input.port);
  }

  let started: { pid: number; started: string; directory: string } | null = null;
  try {
    started = await startBuild({ directory: input.directory, port: input.port, env: siteEnv() });
    await waitForHealth(input.port, expectation(input.release));
  } catch (error) {
    // Release the new managed process before trying to bind the old build on
    // the same port; otherwise the restore always fails with PORT_IN_USE.
    if (started) {
      await stopBuild(started, input.port).catch(() => fail("NEW_PROCESS_STOP_FAILED"));
    }
    if (state.active) {
      try {
        const restored = await restartOld(state, input.port);
        if (restored) {
          await writeState(input.stateRoot, {
            ...state,
            host,
            port: input.port,
            buildRoot: input.buildRoot,
            active: restored,
            updatedAt: new Date().toISOString(),
          });
        }
      } catch {
        fail("PREVIEW_ROLLBACK_FAILED");
      }
      fail("SWITCH_FAILED_RESTORED：" + (error instanceof Error ? error.message : "HEALTH_FAILED"));
    }
    fail("SWITCH_FAILED：" + (error instanceof Error ? error.message : "HEALTH_FAILED"));
  }

  const active: ActiveState = {
    pid: started.pid,
    started: started.started,
    directory: input.directory,
    releaseId: input.release.id,
    sourceCommit: input.release.sourceCommit,
    fingerprint: input.release.dataFingerprint,
  };
  const previous = state.active && state.active.releaseId !== input.release.id
    ? {
      releaseId: state.active.releaseId,
      directory: state.active.directory,
      sourceCommit: state.active.sourceCommit,
      fingerprint: state.active.fingerprint,
    }
    : state.previous;
  await writeState(input.stateRoot, {
    host,
    port: input.port,
    buildRoot: input.buildRoot,
    active,
    previous,
    updatedAt: new Date().toISOString(),
    intent: null,
  });
  return { active, previous };
}

async function withLock<T>(run: () => Promise<T>) {
  const pool = await catalogPool();
  const client = await pool.connect();
  if (!(await acquireCatalogSessionLock(client))) {
    client.release();
    fail("RELEASE_BUSY", 75);
  }
  try {
    return await run();
  } finally {
    await releaseCatalogSessionLock(client).catch(() => undefined);
    client.release();
  }
}

async function publishCommand(values: Record<string, string | boolean | undefined>) {
  const releaseId = String(values.release ?? "");
  if (!releaseId) fail("RELEASE_REQUIRED");
  const commit = String(values.commit ?? "");
  if (!commit) fail("COMMIT_REQUIRED：发布必须固定完整 Git 提交");
  const port = portValue(values.port as string | undefined);
  const stateRoot = stateRootValue(values["state-root"] as string | undefined);
  const buildRoot = await managedBuildRoot(values["build-root"] as string | undefined ?? join(stateRoot, "builds"));
  const as = String(values.as ?? "");
  if (!as) fail("ADMIN_IDENTITY_REQUIRED：--as 必须是当前启用的管理员用户名");

  return withLock(async () => {
    const release = await loadRelease(releaseId);
    if (!release) fail("RELEASE_NOT_FOUND");
    if (release.status !== "frozen") fail(release.status === "failed"
      ? "RELEASE_FAILED_REEXPORT：失败发布已解冻，请重新导出审阅包后再发布"
      : "RELEASE_NOT_FROZEN");
    if (commit !== release.sourceCommit) fail("COMMIT_MISMATCH");
    verifyCommit(commit);
    await authorizeCli(as, release);
    let built;
    try {
      built = await buildRelease(release, stateRoot, buildRoot);
      await stageHealth(built.directory, release);
    } catch (error) {
      await markFailed(release.id, error instanceof Error ? error.message : "BUILD_FAILED", as).catch(() => undefined);
      throw error;
    }
    await setIntent(release.id, "publish");
    let switched;
    try {
      switched = await switchTo({ release, directory: built.directory, port, stateRoot, buildRoot });
    } catch (error) {
      await markFailed(release.id, error instanceof Error ? error.message : "SWITCH_FAILED", as).catch(() => undefined);
      await clearIntent().catch(() => undefined);
      throw error;
    }
    try {
      await markSucceeded({
        releaseId: release.id,
        buildDirectory: built.directory,
        identity: { releaseId: built.identity.releaseId, sourceCommit: built.identity.sourceCommit, dataFingerprint: built.identity.dataFingerprint },
        previousReleaseId: switched.previous?.releaseId ?? null,
        actorName: as,
        action: "publish",
      });
    } catch (error) {
      fail("DB_UPDATE_FAILED：" + (error instanceof Error ? error.message : "unknown"));
    }
    await pruneBuilds(buildRoot, [built.directory, switched.previous?.directory ?? ""].filter(Boolean));
    return {
      action: "publish",
      releaseId: release.id,
      baselineReleaseId: release.baselineReleaseId,
      directory: built.directory,
      port,
      fingerprint: release.dataFingerprint,
      sourceCommit: release.sourceCommit,
      previousReleaseId: switched.previous?.releaseId ?? null,
      rollback: "npm run catalog:release -- rollback" +
        (switched.previous?.releaseId ? " --to " + switched.previous.releaseId : "") +
        " --port " + port + " --state-root " + stateRoot + " --as " + as + " --reason <原因>",
    };
  });
}

async function baselineCommand(values: Record<string, string | boolean | undefined>) {
  const port = portValue(values.port as string | undefined);
  const stateRoot = stateRootValue(values["state-root"] as string | undefined);
  const buildRoot = await managedBuildRoot(values["build-root"] as string | undefined ?? join(stateRoot, "builds"));
  const as = String(values.as ?? "");
  if (!as) fail("ADMIN_IDENTITY_REQUIRED：--as 必须是当前启用的管理员用户名");
  return withLock(async () => {
    const rows = await catalogDatabase().select().from(catalogRelease)
      .where(eq(catalogRelease.schemaVersion, 1)).orderBy(desc(catalogRelease.createdAt));
    const release = values.release ? rows.find(({ id }) => id === values.release) : rows.find((row) => row.baselineReleaseId === null);
    if (!release || release.baselineReleaseId !== null) fail("BASELINE_RELEASE_NOT_FOUND");
    const state = await releaseState();
    if (state?.activeReleaseId && state.activeReleaseId !== release.id) fail("ALREADY_ACTIVE：先使用 rollback 回到基线");
    await authorizeCli(as);
    let built;
    try {
      built = await buildRelease(release, stateRoot, buildRoot);
      await stageHealth(built.directory, release);
    } catch (error) {
      await markFailed(release.id, error instanceof Error ? error.message : "BASELINE_BUILD_FAILED", as).catch(() => undefined);
      throw error;
    }
    await setIntent(release.id, "baseline");
    let switched;
    try {
      switched = await switchTo({ release, directory: built.directory, port, stateRoot, buildRoot });
    } catch (error) {
      await markFailed(release.id, error instanceof Error ? error.message : "BASELINE_SWITCH_FAILED", as).catch(() => undefined);
      await clearIntent().catch(() => undefined);
      throw error;
    }
    await markSucceeded({
      releaseId: release.id,
      buildDirectory: built.directory,
      identity: { releaseId: built.identity.releaseId, sourceCommit: built.identity.sourceCommit, dataFingerprint: built.identity.dataFingerprint },
      previousReleaseId: switched.previous?.releaseId ?? null,
      actorName: as,
      action: "baseline",
    });
    return {
      action: "baseline",
      releaseId: release.id,
      directory: built.directory,
      port,
      fingerprint: release.dataFingerprint,
      sourceCommit: release.sourceCommit,
      activeReleaseId: release.id,
    };
  });
}

async function rollbackCommand(values: Record<string, string | boolean | undefined>) {
  const port = portValue(values.port as string | undefined);
  const stateRoot = stateRootValue(values["state-root"] as string | undefined);
  const as = String(values.as ?? "");
  const reason = String(values.reason ?? "").trim();
  if (!as) fail("ADMIN_IDENTITY_REQUIRED");
  if (!reason) fail("REASON_REQUIRED");
  return withLock(async () => {
    const state = await readState(stateRoot);
    if (state.port !== null && state.port !== port) fail("STATE_TARGET_MISMATCH");
    const dbState = await releaseState();
    const targetId = String(values.to ?? state.previous?.releaseId ?? dbState?.previousReleaseId ?? "");
    if (!targetId) fail("NO_PREVIOUS_RELEASE");
    const target = await loadRelease(targetId);
    if (!target) fail("RELEASE_NOT_FOUND");
    if (target.status !== "succeeded" || !target.buildDirectory) fail("BUILD_MISSING：目标发布没有可用构建");
    const directory = await realpath(target.buildDirectory).catch(() => fail("BUILD_MISSING"));
    const buildRoot = await realpath(state.buildRoot ?? resolve(String(values["build-root"] ?? join(stateRoot, "builds"))))
      .catch(() => fail("BUILD_OUTSIDE_MANAGED_ROOT"));
    if (!directory.startsWith(buildRoot + "/")) fail("BUILD_OUTSIDE_MANAGED_ROOT");
    const identity = await readReleaseIdentity(directory).catch(() => null);
    if (!identity || identity.releaseId !== target.id || identity.dataFingerprint !== target.dataFingerprint ||
        identity.sourceCommit !== target.sourceCommit) fail("BUILD_IDENTITY_MISMATCH");
    await authorizeCli(as);
    const fromId = state.active?.releaseId ?? dbState?.activeReleaseId ?? null;
    if (fromId === target.id) fail("ALREADY_ACTIVE");
    await stageHealth(directory, target);
    await setIntent(target.id, "rollback");
    let switched;
    try {
      switched = await switchTo({ release: target, directory, port, stateRoot, buildRoot });
    } catch (error) {
      await clearIntent().catch(() => undefined);
      throw error;
    }
    await markRolledBack({ toReleaseId: target.id, fromReleaseId: fromId, actorName: as, reason });
    return {
      action: "rollback",
      releaseId: target.id,
      fromReleaseId: fromId,
      directory,
      port,
      fingerprint: target.dataFingerprint,
      previousReleaseId: switched.previous?.releaseId ?? null,
    };
  });
}

async function statusCommand(stateRoot: string) {
  const state = await readState(stateRoot);
  const dbState = await releaseState();
  return {
    host: state.host,
    port: state.port,
    buildRoot: state.buildRoot,
    portState: state.active,
    previous: state.previous,
    intent: state.intent ?? dbState?.intent ?? null,
    db: { activeReleaseId: dbState?.activeReleaseId ?? null, previousReleaseId: dbState?.previousReleaseId ?? null },
  };
}

async function reconcileCommand(stateRoot: string, as: string) {
  return withLock(async () => {
    await authorizeCli(as);
    const state = await readState(stateRoot);
    const dbState = await releaseState();
    const intent = dbState?.intent ?? state.intent;
    if (!intent) return { action: "reconcile", result: "NO_INTENT" };
    if (state.port === null) fail("STATE_UNBOUND：状态文件缺少受管端口，无法核对");
    if (typeof intent.releaseId !== "string" || !["baseline", "publish", "rollback"].includes(String(intent.action))) {
      fail("INVALID_RELEASE_INTENT");
    }
    const rollback = intent.action === "rollback";
    const release = await loadRelease(intent.releaseId);
    if (!release) fail("INTENT_RELEASE_MISSING");
    if (state.active?.releaseId === intent.releaseId) {
      try {
        await waitForHealth(state.port, expectation(release), 10_000);
      } catch (error) {
        // The intended build is listening but unhealthy. Restore the previous
        // build when possible, then mark this release failed and unfreeze it.
        if (state.previous) {
          try {
            const oldRelease = await loadRelease(state.previous.releaseId);
            if (!oldRelease) throw new Error("PREVIOUS_RELEASE_MISSING");
            if (state.active && sameProcess(state.active)) await stopBuild(state.active, state.port);
            const proc = await startBuild({ directory: state.previous.directory, port: state.port, env: siteEnv() });
            await waitForHealth(state.port, expectation(oldRelease));
            await writeState(stateRoot, {
              ...state,
              active: {
                pid: proc.pid,
                started: proc.started,
                directory: state.previous.directory,
                releaseId: oldRelease.id,
                sourceCommit: oldRelease.sourceCommit,
                fingerprint: oldRelease.dataFingerprint,
              },
              updatedAt: new Date().toISOString(),
            });
          } catch {
            fail("RECONCILE_BLOCKED：无法恢复上一构建，保留现场");
          }
        }
        if (!rollback) await markFailed(release.id, "RECONCILE_HEALTH_FAILED", as);
        await clearIntent();
        fail("RECONCILE_HEALTH_FAILED：" + (error instanceof Error ? error.message : "HEALTH_FAILED"));
      }
      if (rollback) {
        await markRolledBack({ toReleaseId: release.id, fromReleaseId: dbState?.activeReleaseId ?? state.previous?.releaseId ?? null,
          actorName: as, reason: "回退后补记数据库状态" });
        return { action: "reconcile", result: "RECORDED", releaseId: release.id };
      }
      await markSucceeded({
        releaseId: release.id,
        buildDirectory: state.active.directory,
        identity: { releaseId: release.id, sourceCommit: release.sourceCommit, dataFingerprint: release.dataFingerprint },
        previousReleaseId: state.previous?.releaseId ?? null,
        actorName: as,
        action: intent.action === "baseline" ? "baseline" : "publish",
      });
      await clearIntent();
      return { action: "reconcile", result: "RECORDED", releaseId: release.id };
    }
    const pids = listeners(state.port);
    if (pids.length && (!state.active || pids.length !== 1 || pids[0] !== state.active.pid || !sameProcess(state.active))) {
      fail("RECONCILE_BLOCKED：目标端口的进程无法安全确认，保留发布记录");
    }
    if (!rollback) await markFailed(release.id, "SWITCH_NOT_COMPLETED", as);
    await clearIntent();
    return { action: "reconcile", result: "NOT_SWITCHED", releaseId: release.id };
  });
}

async function main() {
  if (catalogMode() !== "db") fail("CATALOG_DB_REQUIRED：设置 CATALOG_EDIT_MODE=db 后使用发布 CLI");
  const { positionals: [command], values } = parseArgs({
    allowPositionals: true,
    options: {
      release: { type: "string" }, commit: { type: "string" }, port: { type: "string" },
      "state-root": { type: "string" }, "build-root": { type: "string" }, as: { type: "string" },
      reason: { type: "string" }, to: { type: "string" },
    },
  });
  if (!command || !["baseline", "publish", "rollback", "status", "reconcile"].includes(command)) {
    fail("用法：baseline | publish --release ID --commit SHA | rollback [--to ID] --reason TEXT | status | reconcile（均需 --port 与 --state-root；发布需 --as）");
  }
  if (runtimeCatalogEnabled() && command !== "reconcile") {
    const actor = values.as ?? "";
    let result: unknown;
    if (command === "status") {
      const state = await releaseState();
      result = { mode: "data", activeReleaseId: state?.activeReleaseId, previousReleaseId: state?.previousReleaseId, intent: state?.intent };
    } else {
      if (!actor) fail("ADMIN_IDENTITY_REQUIRED");
      if (command === "rollback") {
        const reason = values.reason?.trim();
        if (!reason) fail("REASON_REQUIRED");
        result = await rollbackDataRelease(actor, reason, values.to);
      } else {
        const id = values.release ?? (command === "baseline" ? (await catalogDatabase().select().from(catalogRelease)
          .orderBy(desc(catalogRelease.createdAt))).find(row => !row.baselineReleaseId)?.id : undefined);
        if (!id) fail("RELEASE_REQUIRED");
        if (command === "baseline" && (await loadRelease(id))?.baselineReleaseId !== null) fail("BASELINE_RELEASE_NOT_FOUND");
        result = await publishDataRelease(id, actor, values.commit);
      }
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  let result: unknown;
  if (command === "publish") result = await publishCommand(values);
  else if (command === "baseline") result = await baselineCommand(values);
  else if (command === "rollback") result = await rollbackCommand(values);
  else if (command === "status") result = await statusCommand(stateRootValue(values["state-root"] as string | undefined));
  else result = await reconcileCommand(stateRootValue(values["state-root"] as string | undefined), String(values.as ?? ""));
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  const code = (error as Error & { exitCode?: number }).exitCode ?? 1;
  console.error(error instanceof Error ? error.message : "CATALOG_RELEASE_FAILED");
  process.exitCode = code;
}).finally(async () => {
  await closeCatalogDatabase().catch(() => undefined);
});
