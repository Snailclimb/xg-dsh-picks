import Link from "next/link";
import { workerOnlineMs } from "@/lib/task-time";
import type { RepositorySyncRun, RunStatus } from "@/server/repository-sync/schema";
import { AdminEmpty } from "./chrome";
import { AdminIcon } from "./admin-icon";

export const runStatusLabel: Record<RunStatus, string> = {
  queued: "排队中", running: "运行中", retrying: "等待重试", succeeded: "成功",
  partial: "部分完成", failed: "失败", skipped: "跳过", interrupted: "已中断",
};

export function runTriggerLabel(run: Pick<RepositorySyncRun, "trigger" | "operatorId">) {
  if (run.trigger === "retry") return run.operatorId ? "手动重试" : "自动续采";
  return run.trigger === "scheduled" ? "定时" : "手动";
}

const reasons: Record<string, string> = {
  NO_BASELINE: "尚未建立有效的发布基线",
  NO_TARGETS: "发布基线中没有已发布插件",
  NO_ELIGIBLE_REPOSITORIES: "已发布插件缺少有效的仓库 ID",
  NOT_DUE: "北京时间当天的采集已完成",
  NPM_MAPPING_REVIEW: "本轮采集结束，剩余 npm 包需要核对映射",
  INCOMPLETE: "有指标请求失败或延期",
  CONTINUATION_SCHEDULED: "已保存本轮进度，已安排自动续采",
  CONTINUATION_STALLED: "连续多轮未取得新数据，等待下次定时采集或手动重试",
  CATALOG_BUSY: "完整采集或发布正在使用目录锁",
  INFRASTRUCTURE_ERROR: "数据库或 worker 执行异常",
  WORKER_INTERRUPTED: "worker 中断，执行未完成",
  QUEUE_JOB_MISSING: "队列任务已丢失或过期",
  MISSING_REPOSITORY_ID: "缺少有效的仓库 ID",
  REPOSITORY_ID_CHANGED: "响应中的仓库 ID 与已批准映射不符",
  HTTP_404: "来源返回 404",
  RATE_LIMIT_DEFERRED: "来源限流，等待冷却",
  GITHUB_PROOF_UNAVAILABLE: "作者仓库暂时不可读，稍后自动复核",
  GITHUB_PROOF_RATE_LIMIT: "核对 npm 包来源时 GitHub 限流，等待冷却",
  RATE_LIMIT: "来源限流，等待冷却",
  DOWNLOAD_BATCH_ITEM_MISSING: "批量响应缺少该包，将单独补采",
  PACKAGE_IDENTITY_UNVERIFIED: "npm 包身份尚未核实",
  NPM_MAPPING_CONFLICT: "npm 包与已审核的映射不符",
  BUDGET: "本轮已达到请求数或时长上限",
  UPSTREAM: "来源服务暂不可用",
  INVALID_RESPONSE: "来源响应格式无效",
  UNSAFE_REDIRECT: "来源返回了范围外的重定向",
  TIMEOUT: "来源请求超时",
  NETWORK: "来源连接失败",
};

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function taskTime(date: Date | string | null | undefined) {
  return date ? dateFormat.format(new Date(date)) : "—";
}

type RunClock = { status: RunStatus; startedAt?: Date | string | null; finishedAt?: Date | string | null; heartbeatAt?: Date | string | null };
function staleRun(run: RunClock, now = Date.now()) {
  return run.status === "running" && now - new Date(run.heartbeatAt ?? 0).getTime() > workerOnlineMs;
}

export function taskDuration(run: RunClock, now = Date.now()) {
  if (!run.startedAt) return "—";
  const end = run.finishedAt ?? (staleRun(run, now) ? run.heartbeatAt : null) ?? now;
  const seconds = Math.max(0, Math.round((new Date(end).getTime() - new Date(run.startedAt).getTime()) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : seconds + " 秒";
}

export function runReason(code: string) {
  return reasons[code] ?? "来源返回错误";
}

export function RunStatusText({ run, asOf }: { run: RunClock; asOf?: number }) {
  const stale = staleRun(run, asOf);
  const label = stale ? "心跳中断，等待恢复" : runStatusLabel[run.status];
  const tone = run.status === "succeeded" ? "admin-ok" : run.status === "failed" ? "admin-bad" :
    ["partial", "retrying", "interrupted"].includes(run.status) || stale ? "admin-warn" : "";
  return <span className={tone}>{label}</span>;
}

export function TasksUnavailable({ availability }: { availability: "file" | "migration" | "unavailable" }) {
  return <AdminEmpty title={availability === "file" ? "仓库更新任务需要数据库模式" :
    availability === "migration" ? "仓库更新任务尚未迁移" : "仓库任务状态暂不可读"}>
    {availability === "file" ? "启用 CATALOG_EDIT_MODE=db 后可使用此任务。" :
      availability === "migration" ? "在目标数据库运行 npm run db:migrate 后刷新页面。" : "检查数据库连接和计划配置后刷新页面。"}
  </AdminEmpty>;
}

export function TaskTitle() {
  return <h2 className="admin-card-title admin-task-title"><AdminIcon iconKey="automation" size="inline" />GitHub 与 npm 指标更新</h2>;
}

export function TaskRunLink({ run, children }: { run: Pick<RepositorySyncRun, "id">; children?: React.ReactNode }) {
  return <Link className="admin-link" href={"/admin/tasks/" + run.id}>{children ?? "查看详情"}</Link>;
}
