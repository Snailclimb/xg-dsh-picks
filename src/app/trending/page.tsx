import Link from "next/link";
import { CatalogPresentation } from "@/components/catalog-presentation";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginToolsShell } from "@/components/plugin-tools-shell";
import { CopyPageLink } from "@/components/copy-page-link";
import { TrendCategory } from "@/components/trend-category";
import { Button } from "@/components/ui/button";
import { formatCount, freshnessSnapshot } from "@/lib/metrics";
import { weekDate, weeklyRising } from "@/lib/weekly-rising";
import { pluginsWithWeeklyDownloads } from "@/server/catalog/weekly-downloads";
import { readPublicCatalog } from "@/server/catalog/public-runtime";
import { selectPresentation } from "@/server/catalog/presentation";

export const metadata = { title: "本周上升榜 | DeepSeek Harness" };

function RisingPeriod({ label, start, end }: { label: string; start: string; end: string }) {
  return <div><dt>{label}</dt><dd>
    <time dateTime={start} title={start}>{start.slice(5).replace("-", "/")}</time>
    {" – "}
    <time dateTime={end} title={end}>{end.slice(5).replace("-", "/")}</time>
  </dd></div>;
}

export default async function Page({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const requested = (await searchParams).category;
  const catalog = await readPublicCatalog();
  const options = catalog.registry.filter(item => !item.redirectTo);
  const category = options.find(item => item.id === requested)?.id ?? "";
  const { coverage, end, rows } = weeklyRising(await pluginsWithWeeklyDownloads(catalog), category, freshnessSnapshot());
  const path = "/trending" + (category ? "?category=" + encodeURIComponent(category) : "");
  const presentation = selectPresentation(catalog.presentation, rows.map(row => row.plugin));
  return <PluginToolsShell><CatalogPresentation value={presentation}><article className="rising-board">
    <header className="rising-heading">
      <h1>本周上升榜</h1>
      {rows.length > 0 && <div className="tool-actions"><CopyPageLink path={path} label="分享榜单" /></div>}
      <p>比较相邻两个 7 天的 npm 下载量，按新增下载次数排名。</p>
    </header>
    <div className="rising-toolbar">
      <div className="rising-filter">
        <TrendCategory category={category} options={options.map(({ id, label }) => ({ id, label }))} />
        {end && <p className="rising-coverage">{coverage} 款插件参与比较</p>}
      </div>
      {end && <dl className="rising-period" aria-label="统计周期（UTC）">
        <RisingPeriod label="前 7 天" start={weekDate(end, -13)} end={weekDate(end, -7)} />
        <RisingPeriod label="近 7 天" start={weekDate(end, -6)} end={end} />
        <div className="rising-timezone"><dt className="sr-only">时区</dt><dd>UTC</dd></div>
      </dl>}
    </div>
    {rows.length ? <div className="rising-table">
      <div className="rising-table-head" aria-hidden="true">
        <span>排名</span><span>插件</span><span>前 7 天</span><span>近 7 天</span><span>下载增量</span>
      </div>
      <ol className="rising-rows" role="list">{rows.map(({ plugin, current, previous, gain }, index) =>
        <li key={plugin.id}>
          <Link className="rising-row" href={"/plugins/" + plugin.id} aria-labelledby={plugin.id + "-rising-name"}>
            <span className="rising-rank" aria-hidden="true">{index + 1}</span>
            <span className="rising-identity">
              <PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} />
              <span className="rising-summary">
                <strong id={plugin.id + "-rising-name"}>{plugin.name}</strong>
                <span className="rising-description">{plugin.shortDescription || plugin.summary}</span>
              </span>
            </span>
            <span className="rising-values">
              <span><small>前 7 天</small><span>{formatCount(previous)}</span></span>
              <span><small>近 7 天</small><span>{formatCount(current)}</span></span>
              <span><small>下载增量</small><strong>+{formatCount(gain)}</strong></span>
            </span>
          </Link>
        </li>
      )}</ol>
    </div> : <div className="tool-empty rising-empty"><h2>{coverage ? "本期暂无下载量上升的插件" : "暂无可比较的周数据"}</h2>
      <p>{coverage ? "已采集插件的下载量均持平或回落。" : "采集到两个完整周期的数据后，这里会显示上升的插件。"}</p>
      <div className="status-page-actions">
        <Button asChild><Link href={"/?sort=npm" + (category ? "&category=" + encodeURIComponent(category) : "") + "#plugins"}>浏览下载排行</Link></Button>
        {category && <Button variant="outline" asChild><Link href="/trending">查看全部分类</Link></Button>}
      </div></div>}
  </article></CatalogPresentation></PluginToolsShell>;
}
