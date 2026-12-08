import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

const endpoint = "https://deepseek1024.com/api/v2/plugins";
const sorts = ["stars", "growth24h", "growth7d", "installs7d", "npmDownloads7d", "newest", "active"] as const;
const metric = z.number().finite().nonnegative().nullable().optional();
const growth = z.number().finite().nullable().optional();
const plugin = z.object({
  id: z.string().min(1), name: z.string().min(1),
  url: z.url().refine((value) => new URL(value).protocol === "https:"),
  description: z.object({ zh: z.string().optional(), en: z.string().optional() }),
  install: z.string().optional(), added: z.string().nullable().optional(),
  stars: metric, growth24h: growth, growth7d: growth, installs7d: metric, npmDownloads7d: metric,
  npmDownloadsStart: z.string().nullable().optional(), npmDownloadsEnd: z.string().nullable().optional(),
  latestReleaseAt: z.string().nullable().optional(), pushedAt: z.string().nullable().optional(),
});
export const websitePage = z.object({
  plugins: z.array(plugin), page: z.number().int().positive(), limit: z.number().int().positive(),
  total: z.number().int().nonnegative(), totalPages: z.number().int().nonnegative(),
  generatedAt: z.iso.datetime(), source: z.string().optional(),
});

export async function collectWebsite(
  sort: typeof sorts[number], maxPages: number,
  fetchPage: (url: string) => Promise<unknown>,
) {
  const items = new Map<string, z.infer<typeof plugin>>();
  const pages: { url: string; generatedAt: string; source: string | null }[] = [];
  let total = 0;
  let totalPages = 0;
  for (let page = 1; page <= maxPages; page++) {
    const url = `${endpoint}?${new URLSearchParams({ sort, page: String(page), limit: "100" })}`;
    const data = websitePage.parse(await fetchPage(url));
    if (data.page !== page || data.limit !== 100 || data.plugins.length > 100 ||
        (data.total > 0 && (data.totalPages < page || data.plugins.length === 0))) {
      throw new Error(`分页响应异常：${url}`);
    }
    if (page > 1 && (data.total !== total || data.totalPages !== totalPages ||
        data.generatedAt !== pages[0].generatedAt)) {
      throw new Error("采集期间来源快照变化，请重试；未覆盖上一份报告。");
    }
    total = data.total;
    totalPages = data.totalPages;
    pages.push({ url, generatedAt: data.generatedAt, source: data.source ?? null });
    for (const entry of data.plugins) items.set(entry.id, entry);
    if (page >= totalPages) break;
  }
  return {
    website: "https://deepseek1024.com/plugins", fetchedAt: new Date().toISOString(), sort,
    total, totalPages, fetchedPages: pages.length,
    complete: pages.length >= totalPages && items.size === total,
    pages, count: items.size,
    notice: "第三方发现线索，未核实作者资料或本项目收录状态。Star/增长可能为共享仓库指标；安装量为来源站统计，不能代表全网热度。",
    plugins: [...items.values()],
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    sort: { type: "string", default: "stars" },
    "max-pages": { type: "string", default: "1" },
    output: { type: "string", default: "reports/data/deepseek1024.json" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("npm run data:website -- [--sort stars|growth24h|growth7d|installs7d|npmDownloads7d|newest|active] [--max-pages 1..200] [--output FILE]\n默认获取 Star 排序前 100 项；只生成报告，不导入或发布。");
    return;
  }
  const sort = z.enum(sorts).parse(values.sort);
  const maxPages = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).parse(values["max-pages"]);
  const report = await collectWebsite(sort, maxPages, async (url) => {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000), redirect: "error",
    });
    if (!response.ok) throw new Error(`来源请求失败：HTTP ${response.status} ${url}`);
    return response.json();
  });
  const output = resolve(values.output!);
  await mkdir(dirname(output), { recursive: true });
  const temporary = `${output}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(report, null, 2) + "\n");
  await rename(temporary, output);
  console.log(`已采集 ${report.count}/${report.total} 项，${report.fetchedPages} 页，${report.complete ? "完整" : "部分"}清单：${output}`);
  if (report.pages.some((page) => page.source === "stale")) console.log("注意：来源返回 stale 缓存数据，请结合 generatedAt 判断时效。");
  console.log("尚未查重或收录；按插件维护指南核对套件、候选和当前数据模式。");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
