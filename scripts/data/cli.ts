import { assertPublicationEligibility } from "./publication-eligibility";
import { defaultCategories } from "../../src/data/category-ids";
import { assertCatalogCategories } from "../../src/server/catalog/category-validation";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { catalogMode } from "../../src/server/catalog/config";
import { checkEditorial, checkObservations, compileCatalog, publishCatalog, published } from "./catalog";
import { checkQueue, discover, importSubmission } from "./candidates";
import { checkDirectoryGroups } from "./groups";
import { HttpClient, type Cooldowns } from "./http";
import { Report } from "./report";
import { checkPluginIcons } from "./icons";
import { reviewReport } from "./review-report";
import { catalogSchema, configSchema } from "./schema";
import { synchronize } from "./sync";
import { collectAuthorAvatars, materializeAuthorAvatars } from "./avatar-collection";
import { BusyLock, projectRoot, readJson, saveReport, withLock, writeJson } from "./storage";

const numberOption = z.string().regex(/^\d+$/).transform(Number);

async function main() {
  const { positionals: [command, ...extra], values } = parseArgs({
    allowPositionals: true,
    options: {
      due: { type: "boolean" },
      offline: { type: "boolean" },
      plugin: { type: "string" },
      file: { type: "string" },
      "max-requests": { type: "string" },
      "time-budget-ms": { type: "string" },
    },
  });
  if (extra.length || !["discover", "sync", "validate", "build", "run", "import"].includes(command) ||
      (values.due && !["run", "sync"].includes(command)) || (command === "run" && !values.due) ||
      (values.offline && command !== "build") || (values.plugin && command !== "sync") || (Boolean(values.file) !== (command === "import")) ||
      ((values["max-requests"] || values["time-budget-ms"]) && !["discover", "sync", "run"].includes(command))) {
    throw new Error("用法：discover | sync [--due] [--plugin ID] | validate | build [--offline] | run --due | import --file FILE");
  }

  // The database is the only editing authority once stage 2 is enabled. The
  // write commands refuse instead of silently rewriting tracked files; only
  // the read-only validate command remains available for comparisons.
  if (catalogMode() === "db" && command !== "validate") {
    console.error("DB_MODE_ACTIVE：数据库模式已启用，写文件命令已停用。请使用 npm run catalog:release / catalog:daily，或先显式恢复文件模式。");
    process.exitCode = 78;
    return;
  }

  const path = (...parts: string[]) => join(projectRoot, ...parts);
  const queuePath = path("data", "candidates", "queue.json");
  const snapshotPath = path("data", "observations", "snapshot.json");
  const catalogPath = path("src", "data", "generated", "catalog.json");
  const reportDir = path("reports", "data");
  const reviewPath = join(reportDir, "review.json");
  const cooldownPath = path(".cache", "data", "cooldowns.json");

  await withLock(path(".cache", "data", "run.lock"), async () => {
    const rawConfig = configSchema.parse(await readJson(path("scripts", "data", "config.json")));
    const config = configSchema.parse({
      ...rawConfig,
      ...(values["max-requests"] ? { requestBudget: numberOption.parse(values["max-requests"]) } : {}),
      ...(values["time-budget-ms"] ? { timeBudgetMs: numberOption.parse(values["time-budget-ms"]) } : {}),
    });
    const { entries, reviews } = checkEditorial(
      await readJson(path("content", "plugins", "editorial.json")),
      await readJson(path("data", "candidates", "reviews.json")),
    );
    const approved = published(entries);
    if (["validate", "build", "run"].includes(command)) {
      assertCatalogCategories(entries, defaultCategories);
      checkDirectoryGroups(await readJson(path("content", "plugins", "groups.json")), approved);
      checkPluginIcons(approved);
    }
    const snapshot = checkObservations(await readJson(snapshotPath));
    const queue = checkQueue(await readJson(queuePath, { schemaVersion: 1, items: [], queries: {} }));
    if (command === "validate") {
      assertPublicationEligibility(entries, snapshot);
      const compiled = compileCatalog(entries, reviews, snapshot);
      const current = catalogSchema.parse(await readJson(catalogPath));
      if (JSON.stringify(compiled.plugins) !== JSON.stringify(current.plugins)) throw new Error("catalog 与当前资料不一致，请运行 npm run data:build");
      console.log("校验通过，已发布条目 " + approved.length + "，本地发现记录 " + queue.items.length);
      return;
    }
    if (command === "build") {
      if (!values.offline) {
        await collectAuthorAvatars(snapshot, approved.map(({ mapping }) => mapping.repositoryUrl));
        await writeJson(snapshotPath, checkObservations(snapshot));
        await materializeAuthorAvatars(snapshot, projectRoot);
      }
      const catalog = await publishCatalog(catalogPath, entries, reviews, snapshot, values.offline ? undefined : path("content", "plugins", "editorial.json"));
      console.log("catalog 已核对，条目 " + catalog.plugins.length + "，生成时间 " + catalog.generatedAt);
      return;
    }

    const now = new Date();
    const started = now.toISOString();
    const runId = "run-" + started.replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 8);
    const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
    const rawCooldowns = z.partialRecord(z.enum(["github-core", "github-search", "npm-registry", "npm-downloads", "github-raw"]), z.number().finite())
      .parse(await readJson(cooldownPath, {})) as Cooldowns;
    const client = new HttpClient(config, token, undefined, undefined, undefined, rawCooldowns);
    const report = new Report();
    const target = values.plugin ? approved.filter(({ id }) => id === values.plugin) : approved;
    if (!target.length && values.plugin) throw new Error("找不到已发布的插件 ID");

    let issues: ReturnType<typeof reviewReport> | undefined;
    let avatars: Awaited<ReturnType<typeof collectAuthorAvatars>> | undefined;
    let completed = false;
    try {
      if (command === "import") {
        const raw = await readJson(resolve(values.file!));
        for (const item of Array.isArray(raw) ? raw : [raw]) {
          if (importSubmission(queue, reviews, item, started)) report.imported++;
        }
        await writeJson(queuePath, checkQueue(queue));
      }
      if (command === "sync" || command === "run") {
        const before = structuredClone(snapshot);
        await synchronize(snapshot, target, client, config, report, !!values.due, now.getTime());
        avatars = await collectAuthorAvatars(snapshot, target.map(({ mapping }) => mapping.repositoryUrl), { now: now.getTime() });
        const next = checkObservations(snapshot);
        issues = reviewReport(approved, before, next, await readJson(reviewPath, []));
        await writeJson(snapshotPath, next);
        await materializeAuthorAvatars(next, projectRoot);
        await writeJson(reviewPath, issues);
      }
      if (command === "discover" || command === "run") {
        await discover(queue, reviews, snapshot, client, config, report, !!values.due, now);
        await writeJson(snapshotPath, checkObservations(snapshot));
        await writeJson(queuePath, checkQueue(queue));
      }
      if (command === "run") await publishCatalog(catalogPath, entries, reviews, snapshot, path("content", "plugins", "editorial.json"));
      completed = true;
    } finally {
      const ended = new Date();
      const output = {
        runId, command, pluginId: values.plugin ?? null, startedAt: started, finishedAt: ended.toISOString(),
        durationMs: ended.getTime() - now.getTime(), completed, authenticatedGitHub: !!token,
        budgets: { requests: config.requestBudget, timeMs: config.timeBudgetMs, newCandidates: config.newCandidates, pagesPerQuery: config.pagesPerQuery, pageSize: config.pageSize },
        minRepositoryStars: config.minRepositoryStars,
        requests: client.requests, totalRequests: client.total, outcomes: report.totals(),
        discovery: report.discovery, imported: report.imported, reviewItems: issues?.length, rows: report.rows,
        avatars,
      };
      await writeJson(cooldownPath, Object.fromEntries(Object.entries(client.cooldowns).filter(([, until]) => until > ended.getTime())));
      await saveReport(reportDir, runId, output);
      console.log(JSON.stringify({ ...output, rows: undefined, discovery: undefined, report: join(reportDir, runId + ".json") }, null, 2));
    }
  });
}

main().catch((error: unknown) => {
  if (error instanceof z.ZodError) {
    for (const issue of error.issues) console.error("数据格式错误：" + issue.path.join(".") + " (" + issue.code + ")");
  } else {
    console.error(error instanceof Error ? error.message : "数据任务失败");
  }
  process.exitCode = error instanceof BusyLock ? 75 : 1;
});
