"use client";

import { AdminBadge } from "./primitives";
import { beijingDateTime } from "@/lib/metrics";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { listReleaseHistory } from "@/server/catalog/store";
import { AdminApiError, adminApi } from "./api";

type History = Awaited<ReturnType<typeof listReleaseHistory>>;
export const releaseHistoryKey = ["admin-release-history"] as const;

function accessDenied(error: unknown) {
  return error instanceof AdminApiError && (error.status === 401 || error.status === 403);
}

export function ReleaseHistory({ initial, children }: { initial: History; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: releaseHistoryKey,
    initialData: initial,
    enabled: open,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const { items } = await adminApi<{ items: History }>("GET", "/admin/api/releases?view=history", undefined, false, signal);
      return items;
    },
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) => {
      if (!open || accessDenied(state.error)) return false;
      return state.data?.some(row => row.status === "frozen" || row.status === "running") ? 5_000 : 30_000;
    },
  });
  const releases = query.data;
  return (
    <details className="admin-card admin-editor-disclosure admin-mt" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>发布记录与回退</summary>
      {accessDenied(query.error) ? <p role="alert">无法读取发布记录，请重新登录后台。</p> : <>
        {children}
        {query.isError && <p role="alert">发布记录刷新失败。<button type="button" onClick={() => query.refetch()}>重试</button></p>}
        {releases.length === 0 ? <p className="admin-meta">尚无发布记录。</p> : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>发布 ID</th><th>状态</th><th>基线</th><th>提交</th><th>指纹</th><th>影响</th><th>创建</th></tr></thead>
              <tbody>
                {releases.map((release) => (
                  <tr key={release.id}>
                    <td><code>{release.id}</code>{release.active ? <AdminBadge tone="success" dot>活动</AdminBadge> : release.previous ? <AdminBadge>上一版</AdminBadge> : null}</td>
                    <td><AdminBadge tone={release.status === "failed" ? "danger" : release.status === "succeeded" ? "success" : "info"}>
                      {release.status}
                    </AdminBadge></td>
                    <td><code>{release.baselineReleaseId ?? "基线"}</code></td>
                    <td><code>{release.sourceCommit.slice(0, 12)}</code></td>
                    <td><code>{release.dataFingerprint.slice(0, 12)}</code></td>
                    <td>{release.affectedCount} 个插件</td>
                    <td>{beijingDateTime(release.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>}
    </details>
  );
}
