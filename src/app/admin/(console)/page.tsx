import Link from "next/link";
import Package from "kubai-icons-react/icons/package";
import Inbox from "kubai-icons-react/icons/inbox";
import Database from "kubai-icons-react/icons/database";
import Activity from "kubai-icons-react/icons/activity";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { RunStatusText, TaskRunLink, TasksUnavailable, taskTime } from "@/components/admin/repository-task";
import { listAudit } from "@/server/admin/audit";
import { adminPageIdentity } from "@/server/admin/page";
import { readWorkbench } from "@/server/admin/workbench";
import { catalogMode } from "@/server/catalog/config";
import { readCatalogOverview } from "@/server/catalog/overview";

export const dynamic = "force-dynamic";

function time(value: string) {
  if (!value) return "未记录";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN", { hour12: false }) : value;
}

function short(value: string | null) {
  return value ? value.slice(0, 12) : "未提供";
}

function previewPort(origin: string | null) {
  if (!origin) return "3213";
  try {
    return new URL(origin).port || "3213";
  } catch {
    return "3213";
  }
}

const collectionLabels: Record<string, string> = {
  unchanged: "无变化", changed: "有变化", partial: "部分完成", failed: "失败", skipped: "跳过",
};
const buildLabels: Record<string, string> = {
  skipped: "未构建", published: "已发布", failed: "失败", "pending-source": "等待源码",
};

export default async function OverviewPage() {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  const catalog = catalogMode() === "db" ? await readCatalogOverview() : null;
  const data = catalog ?? await readWorkbench();
  const repositoryTask = catalog?.repositoryTask;
  const audit = identity.role === "admin" ? await listAudit({ limit: 8 }).catch(() => null) : null;

  const plugin = data.plugins;
  const candidate = data.candidates;
  const collection = data.collection;
  const preview = data.preview;
  const port = previewPort(preview.origin);
  const candidateStatuses = [
    { id: "pending", label: "待审", count: candidate.pending },
    ...(["approved", "needs-info", "rejected"] as const).map((id, index) => ({
      id, label: ["已批准", "需补充", "已拒绝"][index],
      count: catalog ? candidate.decisions[id] : data.candidates.items.filter(item => item.reviewStatus === id).length,
    })),
  ];
  const largestCount = Math.max(1, ...candidateStatuses.map(item => item.count));

  return (
    <>
      <AdminPageHead title="概览" />
      <p className="admin-meta">更新于 {time(data.generatedAt)}</p>

      <section className="admin-grid" aria-label="关键状态">
        <article className="admin-card">
          <p className="admin-kpi-label"><Package size={16} trigger="none" aria-hidden="true" />插件</p>
          <p className="admin-kpi">{plugin.total}</p>
          <p className="admin-kpi-detail">
            {plugin.state === "empty" ? "编辑资料缺失" : `已发布 ${plugin.published}，草稿 ${plugin.draft}，下架 ${plugin.unpublished}`}
          </p>
        </article>
        <article className="admin-card">
          <p className="admin-kpi-label"><Inbox size={16} trigger="none" aria-hidden="true" />待审候选</p>
          <p className="admin-kpi">{candidate.pending}</p>
          <p className="admin-kpi-detail">
            队列 {candidate.total}，审核记录 {candidate.reviews}；批准 {candidate.decisions.approved}，拒绝 {candidate.decisions.rejected}
          </p>
        </article>
        <article className="admin-card">
          <p className="admin-kpi-label"><Database size={16} trigger="none" aria-hidden="true" />采集快照</p>
          <p className="admin-kpi">{collection.snapshot ? collection.snapshot.repositories : "—"}</p>
          <p className="admin-kpi-detail">
            {collection.snapshot
              ? `仓库源 ${collection.snapshot.repositoryErrors}/${collection.snapshot.repositorySources} 错误；文件 ${collection.snapshot.fileErrors}/${collection.snapshot.fileSources}，npm ${collection.snapshot.npmErrors}/${collection.snapshot.npmSources}`
              : "尚未生成观测快照"}
          </p>
        </article>
        <article className="admin-card">
          <p className="admin-kpi-label"><Activity size={16} trigger="none" aria-hidden="true" />预览 {port}</p>
          <p className={`admin-kpi ${preview.state === "reachable" ? "admin-ok" : preview.state === "unreachable" ? "admin-warn" : "admin-bad"}`}>
            {preview.state === "reachable" ? "可读" : preview.state === "unreachable" ? "未响应" : "未配置"}
          </p>
          <p className="admin-kpi-detail">
            {preview.state === "reachable" ? `数据指纹 ${short(preview.version)}` : preview.detail}
          </p>
        </article>
      </section>

      <div className="admin-grid-2 admin-mt">
        <section className="admin-card">
          <div className="admin-card-head">
            <h2 className="admin-card-title">最近采集</h2>
            {repositoryTask
              ? <Link className="admin-link" href="/admin/tasks">查看任务</Link>
              : <span className="admin-meta">最近 10 次摘要</span>}
          </div>
          {repositoryTask ? (repositoryTask.availability !== "ready" ? (
            <TasksUnavailable availability={repositoryTask.availability} />
          ) : repositoryTask.latest ? (
            <dl className="admin-detail">
              <dt>仓库信息更新</dt><dd><TaskRunLink run={repositoryTask.latest}><RunStatusText run={repositoryTask.latest} /></TaskRunLink></dd>
              <dt>入队时间</dt><dd>{taskTime(repositoryTask.latest.queuedAt)}</dd>
              <dt>请求数</dt><dd>{repositoryTask.latest.requests}</dd>
            </dl>
          ) : (
            <AdminEmpty title="暂无仓库更新记录">定时或手动入队后，这里会显示最近一次执行。</AdminEmpty>
          )) : collection.runs.length === 0 ? (
            <AdminEmpty title="还没有本地采集报告">
              采集运行后，这里会显示脱敏摘要。
            </AdminEmpty>
          ) : (
            <ul className="admin-list">
              {collection.runs.map(run => (
                <li key={run.name}>
                  <span>
                    <code>{run.name}</code>
                    <div className="admin-meta">
                      采集 {collectionLabels[run.collection] ?? run.collection}，发布 {buildLabels[run.build] ?? run.build}
                      {run.publishedVersion ? `，版本 ${short(run.publishedVersion)}` : ""}
                    </div>
                  </span>
                  <span className="admin-meta">
                    请求 {run.requests}，{time(run.startedAt)}{run.finishedAt ? ` 至 ${time(run.finishedAt)}` : ""}
                    {run.reason ? <div className="admin-warn">原因 {run.reason}</div> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <h2 className="admin-card-title">预览端口 {port}</h2>
            <span className="admin-meta">只读探测</span>
          </div>
          <dl className="admin-detail">
            <dt>探测地址</dt><dd>{preview.origin ?? "未配置"}</dd>
            <dt>预览状态</dt><dd>{preview.state === "reachable" ? "可读" : preview.state === "unreachable" ? "未响应" : "未配置"}</dd>
            <dt>数据指纹</dt><dd>{short(preview.version)}</dd>
            <dt>受管进程</dt><dd>{preview.managed ? `PID ${preview.managed.pid || "未知"}，启动于 ${time(preview.managed.started)}` : "没有受管状态记录"}</dd>
            <dt>受管版本</dt><dd>{short(preview.managed?.version ?? null)}{preview.managed?.previousVersion ? `，上一版 ${short(preview.managed.previousVersion)}` : ""}</dd>
            <dt>观测时间</dt><dd>{collection.snapshot ? time(collection.snapshot.fetchedAt) : "尚未生成观测快照"}</dd>
            <dt>候选队列</dt><dd>{candidate.note || "队列可读"}</dd>
          </dl>
        </section>
      </div>

      <section className="admin-card admin-mt">
        <div className="admin-card-head">
          <h2 className="admin-card-title">候选队列状态</h2>
          <Link className="admin-link" href="/admin/candidates">查看候选</Link>
        </div>
        {candidate.total ? <dl className="admin-candidate-chart">
          {candidateStatuses.map(({ id, label, count }) => <div key={id} data-status={id}>
            <dt>{label}</dt>
            <dd><meter aria-hidden="true" max={largestCount} value={count} /><span>{count}</span></dd>
          </div>)}
        </dl> : <p className="admin-meta">暂无候选队列数据。</p>}
      </section>

      {identity.role === "admin" ? (
        <section className="admin-card admin-mt">
          <div className="admin-card-head">
            <h2 className="admin-card-title">最近审计</h2>
            <Link className="admin-link" href="/admin/audit">查看全部</Link>
          </div>
          {!audit ? (
            <AdminEmpty title="审计暂不可读">数据库连接不可用或审计记录尚未创建。</AdminEmpty>
          ) : audit.items.length === 0 ? (
            <AdminEmpty title="还没有审计记录">初始化管理员或登录后，这里会追加登录与退出事件。</AdminEmpty>
          ) : (
            <ul className="admin-list">
              {audit.items.map(item => (
                <li key={item.id}>
                  <span>{item.action}<span className="admin-meta"> {item.actorName ?? item.actorType}</span></span>
                  <span className="admin-meta">{time(item.occurredAt.toISOString())} {item.result === "success" ? "成功" : "失败"}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </>
  );
}
