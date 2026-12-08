"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { adminApi, AdminApiError, errorText } from "./api";

const messages: Record<string, string> = {
  REPOSITORY_QUEUE_UNAVAILABLE: "队列尚未就绪，请检查迁移并启动 worker。",
  REPOSITORY_WORKER_START_FAILED: "Worker 启动失败，请检查服务日志、数据库迁移和调度配置后重试。",
  REPOSITORY_WORKER_HEARTBEAT_STALE: "Worker 进程仍在，但心跳已中断。请检查数据库连接和 Worker 日志。",
  REPOSITORY_SCHEDULER_DISABLED: "仓库调度已关闭。",
  REPOSITORY_RUN_NOT_FOUND: "这次执行记录已不存在。",
  REPOSITORY_RUN_NOT_RETRYABLE: "这次执行当前无法重试。",
  UNAVAILABLE: "暂时无法入队，请稍后重试。",
};

export function RunRepositoryTask({ retryOf, offline = false }: { retryOf?: string; offline?: boolean }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const key = useRef<string | null>(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      key.current ??= crypto.randomUUID();
      const result = await adminApi<{ runId: string }>("POST", "/admin/api/tasks/repository-sync",
        retryOf ? { retryOf } : {}, key.current);
      await queryClient.invalidateQueries({ queryKey: ["repository-task-overview"], refetchType: "none" });
      router.push("/admin/tasks/" + result.runId);
    } catch (error) {
      setError(error instanceof AdminApiError ? messages[error.code] ?? errorText(error) : "连接中断，请重试提交。");
      submitting.current = false;
      setBusy(false);
    }
  }
  return <div className="admin-task-action">
    <Button type="button" waiting={busy} disabled={busy} onClick={run}>
      {busy ? "正在入队…" : retryOf ? "重试未完成更新" : offline ? "加入队列" : "立即执行"}
    </Button>
    {error ? <p className="admin-meta admin-bad" role="alert">{error}</p> : null}
  </div>;
}

export function StartRepositoryWorker() {
  const queryClient = useQueryClient();
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function start() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await adminApi("POST", "/admin/api/tasks/repository-sync", { action: "start-worker" }, true);
      await queryClient.invalidateQueries({ queryKey: ["repository-task-overview"] });
    } catch (error) {
      setError(error instanceof AdminApiError && error.code === "UNAVAILABLE" ? "暂时无法启动 Worker，请稍后重试。" :
        error instanceof AdminApiError ? messages[error.code] ?? errorText(error) : "连接中断，请重试启动。");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return <div className="admin-task-action">
    <Button type="button" waiting={busy} disabled={busy} onClick={start}>{busy ? "正在启动…" : "启动 Worker"}</Button>
    {error && <p className="admin-meta admin-bad" role="alert">{error}</p>}
  </div>;
}
