"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { repositoryRunDetail } from "@/server/repository-sync/detail";
import type { RunCounts } from "@/server/repository-sync/schema";
import { AdminEmpty, AdminPageHead } from "./chrome";
import { adminApi } from "./api";
import { RunRepositoryTask } from "./repository-task-actions";
import { runReason, runTriggerLabel, RunStatusText, taskDuration, taskTime } from "./repository-task";

type CountKey = Exclude<keyof RunCounts, "npmDownloadCooldownUntil" | "continuationAt">;
const countLabels: Record<CountKey, string> = {
  total: "合计", succeeded: "成功指标", unchanged: "确认未变（304）", skipped: "跳过",
  failed: "失败", deferred: "延期", blocked: "映射阻塞指标数",
  npmDownloadPackages: "本轮 npm 下载目标包数", npmDownloadPendingPackages: "下载量待补包数（含映射冲突）",
  npmMappingConflictPackages: "需核对映射的包数", npmDownloadIntervalMs: "npm 下载请求间隔（毫秒）", changed: "仓库信息变化",
  npmDownload429: "npm 下载 HTTP 429 次数", npmDownload429Streak: "npm 下载连续 429 次数（跨轮）", npmRateLimitedPackages: "npm 下载限流延期包数",
};

type Detail = Awaited<ReturnType<typeof repositoryRunDetail>>;
export function TaskRunDetail({ initial }: { initial: Detail }) {
  const query = useQuery({
    queryKey: ["repository-run", initial.run.id], initialData: initial, staleTime: 5_000, retry: false,
    queryFn: ({ signal }) => adminApi<Detail>("GET", "/admin/api/tasks/repository-sync/" + initial.run.id, undefined, false, signal),
    refetchInterval: query => query.state.data?.pending ? 5_000 : false,
    refetchOnWindowFocus: query => query.state.data?.pending ? "always" : false,
  });
  const { run, canRetry: mayRetry } = query.data;
  return <>
    <AdminPageHead title="GitHub 与 npm 指标更新" actions={<Link className="admin-link" href="/admin/tasks">返回任务</Link>} />
    {query.isError && <p role="alert">执行状态读取失败。<button onClick={() => query.refetch()}>重试</button></p>}
    <section className="admin-card">
      <div className="admin-card-head admin-task-head">
        <h2 className="admin-card-title">执行详情</h2>
        {mayRetry ? <RunRepositoryTask retryOf={run.id} /> : null}
      </div>
      <dl className="admin-detail admin-task-facts">
        <dt>状态</dt><dd><strong><RunStatusText run={run} /></strong>{run.reasonCode ? `，${runReason(run.reasonCode)}` : ""}</dd>
        <dt>触发</dt><dd>{runTriggerLabel(run)}，第 {run.attempt} 次尝试
          {run.operatorId ? <><br />操作者 <code>{run.operatorId}</code></> : null}
          {run.retryOf ? <> <Link className="admin-link" href={"/admin/tasks/" + run.retryOf}>上次尝试</Link></> : null}</dd>
        <dt>入队</dt><dd>{taskTime(run.queuedAt)}</dd>
        <dt>开始 / 结束</dt><dd>{taskTime(run.startedAt)} / {taskTime(run.finishedAt)}</dd>
        {run.counts?.continuationAt && <><dt>本轮安排的自动续采</dt><dd>{taskTime(new Date(run.counts.continuationAt))}（北京时间）</dd></>}
        <dt>执行耗时</dt><dd>{taskDuration(run)}</dd>
        <dt>执行心跳</dt><dd>{taskTime(run.heartbeatAt)}</dd>
        <dt>请求数</dt><dd>{run.requests}（含 HTTP 重试）</dd>
        {run.counts?.npmDownloadCooldownUntil !== undefined && <><dt>npm 下载冷却至</dt>
          <dd>{run.counts.npmDownloadCooldownUntil ? taskTime(new Date(run.counts.npmDownloadCooldownUntil)) + "（北京时间）" : "无冷却"}</dd></>}
        {run.cooldownUntil ? <><dt>各来源最晚冷却至</dt><dd>{taskTime(run.cooldownUntil)}（北京时间）</dd></> : null}
      </dl>
    </section>

    <div className="admin-grid-2 admin-mt">
      <section className="admin-card">
        <div className="admin-card-head"><h2 className="admin-card-title">采集统计</h2></div>
        {run.counts ? <dl className="admin-detail admin-task-facts">
          {(Object.keys(countLabels) as CountKey[]).map((key) => <div className="admin-task-stat" key={key}>
            <dt>{countLabels[key]}</dt><dd>{run.counts?.[key] ?? "未记录"}</dd>
          </div>)}
        </dl> : <AdminEmpty title="暂无统计">采集记录落库后会显示采集统计。</AdminEmpty>}
        {run.counts ? <p className="admin-meta">仓库、npm 版本和 npm 下载分别计数。缺少仓库 ID 的插件计入跳过。</p> : null}
      </section>
      <section className="admin-card">
        <div className="admin-card-head"><h2 className="admin-card-title">采集与发布</h2></div>
        <dl className="admin-detail admin-task-facts">
          <dt>观测快照</dt><dd><code>{run.observationId ?? "—"}</code></dd>
          <dt>发布基线</dt><dd><code>{run.baselineReleaseId ?? "—"}</code></dd>
          <dt>队列任务</dt><dd><code>{run.jobId}</code></dd>
        </dl>
        <p className="admin-meta">开启实时指标后，公开页面会读取本次采集成功的指标。</p>
      </section>
    </div>

    {run.details.length ? <section className="admin-card admin-mt">
      <div className="admin-card-head admin-task-head">
        <h2 className="admin-card-title">采集问题与跳过明细</h2>
        {run.details.length === 50 ? <span className="admin-meta">最多显示 50 条</span> : null}
      </div>
      <ul className="admin-task-history">
        {run.details.map((item, index) => <li className="admin-task-issue" key={index}>
          <strong>{item.pluginId ? <Link className="admin-link" href={"/admin/plugins/" + encodeURIComponent(item.pluginId)}>{item.target}</Link> : item.target}</strong>
          <span>{runReason(item.code)}{item.retained ? "，已保留旧值" : ""} <code className="admin-meta">{item.code}</code></span>
        </li>)}
      </ul>
    </section> : null}
  </>;
}
