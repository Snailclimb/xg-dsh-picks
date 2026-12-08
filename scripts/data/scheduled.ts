import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, cp, mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { dataVersion, filePreviewVersion } from "../../src/server/preview-version";
import { githubRepositoryOwner, pluginIconFor } from "../../src/data/plugin-icons";
import { catalogMode } from "../../src/server/catalog/config";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { runDaily } from "../catalog/daily";
import { adoptPreview, buildPreview, ensurePreview, git, previewState, pruneBuilds, publishPreview, readPreview, run } from "./preview";
import { catalogSchema } from "./schema";
import { collectionResult } from "./scheduled-result";
import { BusyLock, projectRoot, readJson, saveReport, withLock } from "./storage";

const cache = join(projectRoot, ".cache", "data");
const output = join(projectRoot, "reports", "data");
const reports = join(output, "scheduled");
const catalog = "src/data/generated/catalog.json";
const groups = "content/plugins/groups.json";
const snapshot = "data/observations/snapshot.json";
const avatars = "src/data/generated/author-avatars.json";
const sourceInputs = [catalog, groups, snapshot, avatars];
const cli = join(projectRoot, "node_modules", "tsx", "dist", "cli.mjs");
const port = 3213;
const summarySchema = z.object({
  completed: z.boolean(), report: z.string(), totalRequests: z.number(), reviewItems: z.number().optional(),
  outcomes: z.record(z.string(), z.object({ ok: z.number(), "not-modified": z.number(), failed: z.number(),
    skipped: z.number(), deferred: z.number() })),
});

async function currentVersion() {
  const [data, directoryGroups, avatarManifest] = await Promise.all([catalog, groups, avatars].map(path => readJson(join(projectRoot, path))));
  // Read the original key order, matching the JSON imported by Next.
  catalogSchema.parse(data);
  const { plugins } = data as z.infer<typeof catalogSchema>;
  const manifest = avatarManifest as Record<string, { path: string }>;
  const paths = plugins.map(plugin => manifest[githubRepositoryOwner(plugin.repositoryUrl)?.toLowerCase() ?? ""]?.path ?? null);
  return filePreviewVersion(dataVersion(plugins, directoryGroups, plugins.map(pluginIconFor)), paths);
}

function checkSourceChanges() {
  const changed = git("status", "--porcelain=v1", "-z", "--untracked-files=all");
  return changed.split("\0").filter(Boolean).every(line =>
    line.slice(0, 2).match(/^[ M][ M]$/) && [catalog, snapshot, avatars, "ACCEPTANCE.md"].includes(line.slice(3)) ||
    line.startsWith("?? docs/") || line.startsWith("?? public/author-avatars/") || line === "?? " + avatars);
}

function dataCommand(args: string[], timeout: number, collect = false) {
  return run(process.execPath, [cli, "scripts/data/cli.ts", ...args], projectRoot, timeout, {
    PATH: process.env.PATH, ...(process.env.GITHUB_TOKEN ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN } : {}),
    ...(process.env.GH_TOKEN ? { GH_TOKEN: process.env.GH_TOKEN } : {}),
  }, collect);
}

async function captureBuild(revision: string, expected: string, id: string) {
  const root = join(previewState, "builds");
  const directory = join(root, "build-" + id);
  const archive = join(root, id + ".tar");
  await mkdir(directory, { recursive: true });
  try {
    git("archive", "--format=tar", "--output=" + archive, revision);
    const extraction = await run("tar", ["-xf", archive, "-C", directory], projectRoot, 45_000, { PATH: process.env.PATH });
    if (extraction.code !== 0) throw new Error("SOURCE_ARCHIVE_FAILED");
    await withLock(join(cache, "run.lock"), async () => {
      if (expected !== await currentVersion()) throw new Error("DATA_CHANGED_DURING_BUILD");
      for (const file of sourceInputs) await copyFile(join(projectRoot, file), join(directory, file));
      await cp(join(projectRoot, "public/author-avatars"), join(directory, "public/author-avatars"), { recursive: true, force: true });
    });
    await cp(join(projectRoot, "node_modules"), join(directory, "node_modules"), {
      recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
    });
    await buildPreview(directory);
    return { directory: await realpath(directory), version: expected };
  } finally {
    await rm(archive, { force: true });
  }
}

function errorCode(error: unknown) {
  return error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "LOCAL_OPERATION_FAILED";
}

async function scheduled() {
  const started = new Date();
  const id = started.toISOString().replace(/[:.]/g, "-").toLowerCase() + "-" + randomUUID().slice(0, 8);
  const state: {
    startedAt: string;
    finishedAt?: string;
    collection: "unchanged" | "changed" | "partial" | "failed" | "skipped";
    build: "skipped" | "published" | "failed" | "pending-source";
    version?: string;
    report?: string;
    requests?: number;
    reviewItems?: number;
    outcomes?: z.infer<typeof summarySchema>["outcomes"];
    publishedAt?: string;
    publishedVersion?: string | null;
    previewRestarted?: boolean;
    reason?: string;
  } = { startedAt: started.toISOString(), collection: "failed", build: "skipped" };
  try {
    await withLock(join(cache, "scheduled.lock"), async () => {
      const before = await currentVersion();
      const revision = git("rev-parse", "HEAD");
      const previous = await readPreview();
      if (previous) {
        try { state.previewRestarted = await ensurePreview(previous, port); }
        catch (error) { state.reason = errorCode(error); }
      }
      const result = await dataCommand(["run", "--due"], 630_000, true);
      if (result.code === 75) throw new BusyLock("COLLECTION_BUSY");
      const capture = summarySchema.safeParse(result.output ? JSON.parse(result.output) : null);
      if (capture.success) {
        state.report = capture.data.report;
        state.requests = capture.data.totalRequests;
        state.reviewItems = capture.data.reviewItems;
        state.outcomes = capture.data.outcomes;
      }
      if (result.code || !capture.success || !capture.data.completed) throw new Error("COLLECTION_FAILED");
      const validation = await dataCommand(["validate"], 30_000);
      if (validation.code === 75) throw new BusyLock("COLLECTION_BUSY");
      if (validation.code !== 0) throw new Error("DATA_VALIDATION_FAILED");
      const after = await currentVersion();
      state.version = after;
      state.collection = collectionResult(before, after, capture.data.outcomes);
      const current = await readPreview();
      state.publishedAt = current?.publishedAt;
      state.publishedVersion = current?.active.version;
      if (current?.active.version === after) {
        if (state.reason) throw new Error(state.reason);
        return;
      }
      if (!checkSourceChanges() || revision !== git("rev-parse", "HEAD")) {
        state.build = "pending-source";
        return;
      }
      // Hold the collection lock while copying the validated inputs. Other
      // source commands can run again during the isolated build.
      try {
        const candidate = await captureBuild(revision, after, id);
        if (!checkSourceChanges() || revision !== git("rev-parse", "HEAD")) {
          state.build = "pending-source";
          return;
        }
        const published = await publishPreview(candidate, port, current);
        state.build = "published";
        state.publishedAt = published.publishedAt;
        state.publishedVersion = published.active.version;
      } catch (error) {
        state.build = "failed";
        throw error;
      } finally {
        const keep = await readPreview();
        await pruneBuilds([keep?.active.directory, keep?.previous?.directory].filter((value): value is string => !!value));
      }
    });
  } catch (error) {
    if (error instanceof BusyLock && state.collection === "failed") {
      state.collection = "skipped";
      state.reason = "LOCK_BUSY";
    } else {
      state.reason = errorCode(error);
      process.exitCode = 1;
    }
  } finally {
    state.finishedAt = new Date().toISOString();
    await saveReport(reports, "run-" + id, state);
    console.log(JSON.stringify(state, null, 2));
  }
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    "adopt-pid": { type: "string" }, directory: { type: "string" }, rollback: { type: "boolean" },
    due: { type: "boolean" }, fixtures: { type: "string" },
  } });
  if (catalogMode() === "db") {
    // Stage 2 uses the database collector, not the file scheduler or 3213.
    if (positionals.length || values["adopt-pid"] || values.directory || values.rollback) {
      console.error("DB_MODE_ACTIVE：数据库模式不支持文件预览接管或回退，请使用 npm run catalog:release。");
      process.exitCode = 78;
      return;
    }
    try {
      const summary = await runDaily({ due: values.due ?? true, fixtures: values.fixtures });
      console.log(JSON.stringify(summary, null, 2));
    } finally {
      await closeCatalogDatabase().catch(() => undefined);
    }
    return;
  }
  if (values.fixtures) throw new Error("INVALID_ARGUMENTS");
  if (positionals.length) throw new Error("INVALID_ARGUMENTS");
  if (values["adopt-pid"] || values.directory || values.rollback) {
    await withLock(join(cache, "scheduled.lock"), async () => {
      if (values.rollback && !values["adopt-pid"] && !values.directory) {
        const current = await readPreview();
        if (!current?.previous) throw new Error("NO_PREVIOUS_BUILD");
        const record = await publishPreview(current.previous, port, current);
        console.log(JSON.stringify({ version: record.active.version, publishedAt: record.publishedAt }, null, 2));
      } else if (!values.rollback && values["adopt-pid"] && /^\d+$/.test(values["adopt-pid"]) && values.directory) {
        await adoptPreview(Number(values["adopt-pid"]), values.directory, port);
        console.log("已接管本项目现有预览进程。");
      } else throw new Error("INVALID_ARGUMENTS");
    });
    return;
  }
  await scheduled();
}

main().catch(error => {
  console.error(error instanceof BusyLock ? "LOCK_BUSY" : errorCode(error));
  process.exitCode = 1;
});
