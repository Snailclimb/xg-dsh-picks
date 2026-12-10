"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { listPath } from "@/lib/admin-list-path";
import type { repositoryTaskOverview } from "@/server/repository-sync/runs";
import type { RunStatus } from "@/server/repository-sync/schema";
import { AdminApiError, adminApi } from "./api";
import { AdminEmpty } from "./chrome";
import { RunRepositoryTask, StartRepositoryWorker } from "./repository-task-actions";
import { runStatusLabel, runTriggerLabel, RunStatusText, taskDuration, TaskRunLink, taskTime, TaskTitle } from "./repository-task";

type Overview = Extract<Awaited<ReturnType<typeof repositoryTaskOverview>>, { availability: "ready" }>;
const path = "/admin/tasks";

function accessDenied(error: unknown) {
  return error instanceof AdminApiError && (error.status === 401 || error.status === 403);
}

export function TaskOverview({ initial, status, cursor }: { initial: Overview; status?: RunStatus; cursor?: string }) {
  const query = useQuery({
    queryKey: ["repository-task-overview", status ?? "", cursor ?? ""], initialData: initial,
    staleTime: 5_000, retry: false,
    queryFn: ({ signal }) => adminApi<Overview>("GET", listPath("/admin/api/tasks/repository-sync", { status, cursor }), undefined, false, signal),
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) => {
      if (accessDenied(state.error)) return false;
      if (state.data?.current) return 5_000;
      return state.data?.enabled ? 30_000 : false;
    },
  });
  if (accessDenied(query.error)) return <AdminEmpty title="无法读取任务">请重新登录后台后再查看任务。</AdminEmpty>;
  const view = query.data;
  const history = view.history;
  return <>
    {query.isError && <p role="alert">任务状态刷新失败。<button onClick={() => query.refetch()}>重试</button></p>}
    <section className="admin-card">
      <div className="admin-card-head admin-task-head">
        <TaskTitle />
        <div className="admin-task-controls">
          {view.canStartWorker && !query.isError && <StartRepositoryWorker />}
          {view.current ? <TaskRunLink run={view.current}>{view.current.status === "queued" ? "查看排队任务" :
            view.current.status === "retrying" ? "查看待重试任务" : view.current.stale ? "查看任务详情" : "查看当前执行"}</TaskRunLink> :
            view.canRun && !query.isError ? <RunRepositoryTask offline={!view.online} /> : null}
        </div>
      </div>
      <dl className="admin-detail admin-task-facts">
        <dt>定时计划</dt><dd>{view.enabled ? "已启用" : "已关闭"}，{view.schedule}</dd>
        <dt>Worker</dt><dd><span className={view.online ? "admin-ok" : "admin-warn"}>{view.online ? "在线" : "离线"}</span>
          {view.heartbeatAt ? `，最近心跳 ${taskTime(view.heartbeatAt)}` : "，暂无心跳"}</dd>
        <dt>下次计划</dt><dd>{taskTime(view.nextAt)}{view.nextAt && !view.online ? "（worker 离线，等待恢复）" : ""}</dd>
        <dt>最近任务</dt><dd>{view.latest ? <TaskRunLink run={view.latest}><RunStatusText run={view.latest} asOf={view.asOf} />，{taskTime(view.latest.queuedAt)}</TaskRunLink> : "暂无记录"}</dd>
      </dl>
      {view.enabled && !view.online && <p className="admin-note">{view.current?.status === "queued" ?
        "任务已入队，等待 Worker 恢复后领取。" : view.initialized ?
        "Worker 离线，恢复后会检查错过的计划。" : "首次启动 Worker 后将初始化队列并注册计划。"}</p>}
      <p className="admin-meta">检查已发布插件的 GitHub 仓库，以及已确认 npm 包的版本和下载量。开启实时指标后，公开页面会读取采集结果。</p>
    </section>

    <section className="admin-mt" aria-labelledby="repository-history">
      <div className="admin-card-head admin-task-head">
        <h2 className="admin-card-title" id="repository-history">执行历史</h2>
        <form action={path} method="get" className="admin-filters admin-task-filter">
          <label className="admin-meta" htmlFor="task-status">状态</label>
          <select id="task-status" name="status" defaultValue={status ?? ""} key={status ?? "all"}>
            <option value="">全部</option>
            {Object.entries(runStatusLabel).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
          <Button variant="outline" type="submit">筛选</Button>
        </form>
      </div>
      {history.items.length ? <ul className="admin-card admin-task-history">
        {history.items.map((run) => <li key={run.id} className="admin-task-row">
          <div><strong><RunStatusText run={run} asOf={view.asOf} /></strong><div className="admin-meta">{runTriggerLabel(run)}，第 {run.attempt} 次尝试</div></div>
          <div>{taskTime(run.startedAt ?? run.queuedAt)}<div className="admin-meta">{run.startedAt ? "开始时间" : "入队时间"}，{taskDuration(run, view.asOf)}</div></div>
          <div className="admin-meta">{run.counts ?
            `成功 ${run.counts.succeeded}，未变 ${run.counts.unchanged}，跳过 ${run.counts.skipped}，失败 ${run.counts.failed}，延期 ${run.counts.deferred}` :
            "暂无采集统计"}
            {run.counts?.npmDownload429 !== undefined && <div>npm 下载收到 {run.counts.npmDownload429} 次 429，{run.counts.npmRateLimitedPackages} 个包因限流延期</div>}
            {run.counts?.npmDownloadPendingPackages !== undefined && <div>本轮下载量待补 {run.counts.npmDownloadPendingPackages} / {run.counts.npmDownloadPackages} 个包，映射待核对 {run.counts.npmMappingConflictPackages} 个包</div>}
          </div>
          <TaskRunLink run={run} />
        </li>)}
      </ul> : <AdminEmpty title={status ? "没有符合状态的记录" : "暂无执行记录"}>定时或手动入队后，执行记录会显示在这里。</AdminEmpty>}
      {cursor || history.nextCursor ? <div className="admin-pagination">
        {cursor ? <Link className="admin-link" href={listPath(path, { status })}>返回最新记录</Link> : <span />}
        {history.nextCursor ? <Link className="admin-link" href={listPath(path, { status, cursor: history.nextCursor })}>下一页</Link> : null}
      </div> : null}
    </section>
  </>;
}
