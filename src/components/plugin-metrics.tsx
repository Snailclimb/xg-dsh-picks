import { toSvg } from "kubai-icons";
import Star from "kubai-icons/icons/star";
import CalendarClock from "kubai-icons/icons/calendar-clock";
import Archive from "kubai-icons/icons/archive";
import Package from "kubai-icons/icons/package";
import Download from "kubai-icons/icons/download";
import FileText from "kubai-icons/icons/file-text";
import FolderOpen from "kubai-icons/icons/folder-open";
import CircleDot from "kubai-icons-react/icons/circle-dot";
import GitBranch from "kubai-icons-react/icons/git-branch";
import type { ReactNode } from "react";
import type { Plugin } from "@/data/catalog-types";
import { PluginStatus } from "./plugin-status";
import { beijingDate, beijingDateTime, formatCount, isStale } from "@/lib/metrics";

type Icon = Parameters<typeof toSvg>[0];

function MetricIcon({ icon, accent = false }: { icon: Icon; accent?: boolean }) {
  const svg = toSvg(icon, { size: 18, variant: "soft", color: accent ? "#b87813" : "#4864c4" });
  // Data-URI icons work under the stricter admin preview CSP as well.
  return <span className="metric-icon" data-accent={accent || undefined} aria-hidden="true">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)} alt="" width={18} height={18} />
  </span>;
}

function MetricDate({ value, now, showTime = false, label }: { value: string; now: number; showTime?: boolean; label?: string }) {
  return <span className="source-date">
    {label ?? (showTime ? "确认时间" : "确认日期")} <time dateTime={value}>{showTime ? beijingDateTime(value) : beijingDate(value)}</time>
    {isStale(value, now) && <span className="metric-stale">待更新</span>}
  </span>;
}

function MetricRow({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return <div className="metric-row"><dt>{icon}<span>{label}</span></dt><dd>{children}</dd></div>;
}

export function PluginSource({ plugin, showRepository = false, showSource = true }: { plugin: Plugin; showRepository?: boolean; showSource?: boolean }) {
  if (!showSource && !showRepository && !plugin.subpath) return null;
  return <dl className="metric-list metric-source">
    {showSource && <MetricRow icon={<MetricIcon icon={FileText} />} label="资料来源">
      {plugin.infoSource}<span className="source-date">核对日期 <time dateTime={plugin.sourceCheckedAt}>{plugin.sourceCheckedAt}</time></span>
    </MetricRow>}
    {(showRepository || plugin.subpath) && <MetricRow icon={<MetricIcon icon={FolderOpen} />} label={showRepository ? "仓库" : "仓库路径"}>
      {showRepository && <code>{plugin.repositoryUrl}</code>}{showRepository && plugin.subpath && <br />}{plugin.subpath && <code>{plugin.subpath}</code>}
    </MetricRow>}
  </dl>;
}

export function PluginHighlights({ metrics, freshnessAt, audience = "admin" }: {
  metrics: Plugin["metrics"]; freshnessAt: number; audience?: "public" | "admin";
}) {
  const { github, npm } = metrics;
  if (audience === "public") {
    const downloads = npm.state === "confirmed" ? npm.downloads : null;
    const highlights = [
      { label: "仓库 Star", value: github?.stars },
      { label: "仓库 Fork", value: github?.forks },
      { label: "近 30 天下载", value: downloads?.count },
    ].filter((item): item is { label: string; value: number } => item.value !== undefined);
    if (!highlights.length) return null;
    return <dl className="metric-highlights public-metric-highlights">
      {highlights.map(({ label, value }) => <div className="metric-highlight" key={label}>
        <dt><span>{label}</span></dt><dd><strong>{formatCount(value)}</strong></dd>
      </div>)}
    </dl>;
  }
  return <dl className="metric-highlights">
      <div className="metric-highlight"><dt><MetricIcon icon={Star} accent /><span>仓库 Star</span></dt><dd>
        <strong>{github ? formatCount(github.stars) : "暂无数据"}</strong>
        {github && <MetricDate value={github.lastSuccessAt} now={freshnessAt} showTime={github.archived !== undefined} />}
      </dd></div>
      <div className="metric-highlight"><dt><MetricIcon icon={CalendarClock} /><span>仓库推送</span></dt><dd>
        <strong>{github?.pushedAt ? <time dateTime={github.pushedAt}>{beijingDate(github.pushedAt)}</time> : "暂无数据"}</strong>
      </dd></div>
    </dl>;
}

export function PublicPluginMetrics({ plugin, metrics, freshnessAt }: {
  plugin: Plugin;
  metrics: Plugin["metrics"];
  freshnessAt: number;
}) {
  const { github, npm } = metrics;
  const version = npm.state === "confirmed" ? npm.version : null;
  const downloads = npm.state === "confirmed" ? npm.downloads : null;
  const confirmations = [
    { label: "GitHub 仓库", date: github?.lastSuccessAt },
    { label: "Fork 与 Issue", date: github?.countsCheckedAt },
    { label: "npm 版本", date: version?.lastSuccessAt },
    { label: "npm 下载", date: downloads?.lastSuccessAt },
  ].flatMap(({ label, date }) => date && Number.isFinite(Date.parse(date)) ? [{ label, date }] : []);
  const oldestConfirmation = confirmations.reduce<string | undefined>((oldest, { date }) =>
    !oldest || Date.parse(date) < Date.parse(oldest) ? date : oldest, undefined);
  const displayedDate = oldestConfirmation ?? plugin.sourceCheckedAt;
  const hasDetailRows = Boolean(github?.pushedAt) || github?.openIssues !== undefined || npm.state === "confirmed";
  return <div className="metrics-content">
    <PluginHighlights metrics={metrics} freshnessAt={freshnessAt} audience="public" />
    {github?.archived === true && <PluginStatus kind="archive" />}
    {hasDetailRows && <dl className="metric-list">
      {github?.pushedAt && <MetricRow icon={<span className="metric-icon" aria-hidden="true"><GitBranch size={18} variant="soft" trigger="none" /></span>} label="仓库推送">
        <time dateTime={github.pushedAt}>{beijingDate(github.pushedAt)}</time>
      </MetricRow>}
      {github?.openIssues !== undefined && <MetricRow icon={<span className="metric-icon" aria-hidden="true"><CircleDot size={18} variant="soft" trigger="none" /></span>} label="开放 Issue">
        {formatCount(github.openIssues)}
      </MetricRow>}
      {npm.state === "confirmed" && <MetricRow icon={<MetricIcon icon={Package} />} label="npm 包">
        <code>{npm.name}{version && "@" + version.version}</code>
        {version?.publishedAt && <span className="source-date">发布于 <time dateTime={version.publishedAt}>{beijingDate(version.publishedAt)}</time></span>}
      </MetricRow>}
    </dl>}
    {displayedDate && <details className="metrics-checked">
      <summary title="查看资料核对日期及各项数据确认时间">
        <MetricDate value={displayedDate} now={freshnessAt} label="数据更新于" />
      </summary>
      {oldestConfirmation && <p>上方显示各项指标中最早的确认日期。</p>}
      {confirmations.map(({ label, date }) => <p key={label}>{label} <time dateTime={date}>{beijingDateTime(date)}</time>
        {isStale(date, freshnessAt) && <span className="metric-stale">待更新</span>}</p>)}
      {downloads && <p>下载统计区间 {downloads.start} 至 {downloads.end}（UTC）</p>}
      {plugin.sourceCheckedAt && <p>公开资料于 <time dateTime={plugin.sourceCheckedAt}>{plugin.sourceCheckedAt}</time> 核对，来源包括{plugin.infoSource.replace(/。+$/, "")}。</p>}
    </details>}
  </div>;
}

export function PluginMetrics({ metrics, freshnessAt }: {
  metrics: Plugin["metrics"];
  freshnessAt: number;
}) {
  const { github, npm } = metrics;
  return <div className="metrics-content">
    <PluginHighlights metrics={metrics} freshnessAt={freshnessAt} />
    <dl className="metric-list">
      {github?.archived !== undefined &&
        <MetricRow icon={<MetricIcon icon={Archive} />} label="仓库状态">{github.archived ? "已归档" : "未归档"}</MetricRow>}
      {npm.state === "confirmed" ? <>
        <MetricRow icon={<MetricIcon icon={Package} />} label="npm 包"><code>{npm.name}</code></MetricRow>
        <MetricRow icon={<MetricIcon icon={Package} />} label="npm 版本">{npm.version ? <>
          {npm.version.version}
          {npm.version.publishedAt && <span className="source-date">发布于 <time dateTime={npm.version.publishedAt}>{beijingDate(npm.version.publishedAt)}</time></span>}
          <MetricDate value={npm.version.lastSuccessAt} now={freshnessAt} />
        </> : "暂无数据"}</MetricRow>
        <MetricRow icon={<MetricIcon icon={Download} />} label="npm 下载">{npm.downloads ? <>
          {formatCount(npm.downloads.count)}
          <span className="source-date"><time dateTime={npm.downloads.start}>{npm.downloads.start}</time> 至 <time dateTime={npm.downloads.end}>{npm.downloads.end}</time>（UTC）</span>
          <MetricDate value={npm.downloads.lastSuccessAt} now={freshnessAt} />
        </> : "暂无统计"}</MetricRow>
      </> : <MetricRow icon={<MetricIcon icon={Package} />} label="npm 包">{npm.state === "none" ? "无公开包" : "映射待确认"}</MetricRow>}
    </dl>
  </div>;
}
