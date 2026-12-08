import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import catalog from "../../src/data/generated/catalog.json";
import { repoSlug } from "./schema";
import { projectRoot } from "./storage";

const execute = promisify(execFile);
const output = join(projectRoot, "src/data/generated/repository-counts.json");
const row = z.object({ url: z.string(), forks: z.number().int().nonnegative(), openIssues: z.number().int().nonnegative(), checkedAt: z.iso.datetime() });
const document = z.object({ schemaVersion: z.literal(1), repositories: z.record(z.string(), row) });
const resultRow = z.object({ url: z.string(), forkCount: z.number().int().nonnegative(), issues: z.object({ totalCount: z.number().int().nonnegative() }) }).nullable();

async function main() {
  const previous = document.parse(JSON.parse(await readFile(output, "utf8")));
  const repositories = { ...previous.repositories };
  const slugs = [...new Set(catalog.plugins.map(({ repositoryUrl }) => repoSlug(repositoryUrl)).filter((slug): slug is string => slug !== null))];
  let success = 0;
  for (let start = 0; start < slugs.length; start += 30) {
    const chunk = slugs.slice(start, start + 30);
    const fields = chunk.map((slug, i) => {
      const [owner, name] = slug.split("/");
      return `r${i}: repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}) { url forkCount issues(states:OPEN) { totalCount } }`;
    });
    let stdout: string;
    try {
      ({ stdout } = await execute("gh", ["api", "graphql", "-f", `query=query { ${fields.join(" ")} }`], { maxBuffer: 2 * 1024 * 1024 }));
    } catch (error) {
      stdout = typeof error === "object" && error !== null && "stdout" in error ? String(error.stdout) : "";
      if (!stdout) { console.error(`批次 ${start + 1} 查询失败`); continue; }
    }
    let data: Record<string, unknown>;
    try { data = z.object({ data: z.record(z.string(), z.unknown()) }).parse(JSON.parse(stdout)).data; }
    catch { console.error(`批次 ${start + 1} 返回无效数据`); continue; }
    const checkedAt = new Date().toISOString();
    for (const [i, slug] of chunk.entries()) {
      const parsed = resultRow.safeParse(data[`r${i}`]);
      if (!parsed.success || !parsed.data) continue;
      const result = parsed.data;
      repositories[slug.toLowerCase()] = { url: result.url, forks: result.forkCount, openIssues: result.issues.totalCount, checkedAt };
      success++;
    }
    console.log(`已查询 ${Math.min(start + chunk.length, slugs.length)} / ${slugs.length} 个仓库`);
  }
  const retained = Object.fromEntries(Object.entries(repositories).filter(([slug]) => slugs.some((item) => item.toLowerCase() === slug)));
  const validated = document.parse({ schemaVersion: 1, repositories: retained });
  await writeFile(output + ".tmp", JSON.stringify(validated, null, 2) + "\n");
  const { rename } = await import("node:fs/promises");
  await rename(output + ".tmp", output);
  console.log(`成功更新 ${success} / ${slugs.length} 个仓库`);
  if (success < slugs.length) process.exitCode = 1;
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "采集失败"); process.exitCode = 1; });
