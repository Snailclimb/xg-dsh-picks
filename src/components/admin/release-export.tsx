"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AdminApiError, adminApi, errorText } from "./api";
import { releaseHistoryKey } from "./release-history";

type ReadyPlugin = { id: string; pluginId: string; version: number; intent: string; name: string };
type ReadyGroup = { id: string; groupId: string; version: number; deleted: boolean; name: string };
type FrozenRelease = { releaseId: string; dataFingerprint: string; command: string; affectedPluginIds: string[] };

export function ReleaseExportForm(input: {
  baselineReleaseId: string | null;
  runtime: boolean;
  selectedPluginId?: string;
  ready: { plugins: ReadyPlugin[]; groups: ReadyGroup[]; category: { id: string; version: number } | null };
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [plugins, setPlugins] = useState(() => input.ready.plugins
    .filter(plugin => !input.selectedPluginId || plugin.pluginId === input.selectedPluginId).map(({ id }) => id));
  const [groups, setGroups] = useState(() => input.selectedPluginId ? [] : input.ready.groups.map(({ id }) => id));
  const [categorySelected, setCategorySelected] = useState(!input.selectedPluginId);
  const [commit, setCommit] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [result, setResult] = useState<FrozenRelease | null>(null);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);

  const chosenPlugins = input.ready.plugins.filter(({ id }) => plugins.includes(id));
  const chosenGroups = input.ready.groups.filter(({ id }) => groups.includes(id));
  const chosenCategory = categorySelected ? input.ready.category : null;
  const selectedCount = chosenPlugins.length + chosenGroups.length + Number(Boolean(chosenCategory));
  const pending = input.runtime ? result : null;
  const canSubmit = !busy && Boolean(pending || (input.baselineReleaseId && selectedCount && (input.runtime || commit)));
  const selectionDisabled = busy || pending !== null;

  function toggle(list: string[], set: (next: string[]) => void, id: string) {
    set(list.includes(id) ? list.filter((value) => value !== id) : [...list, id]);
  }

  async function release() {
    if (!canSubmit) return;
    setBusy(true);
    setMessage(null);
    setIssues([]);
    if (!input.runtime) setResult(null);

    try {
      const frozen = pending ?? await adminApi<FrozenRelease>(
        "POST", "/admin/api/releases/export",
        {
          baselineReleaseId: input.baselineReleaseId,
          commit: input.runtime ? undefined : commit,
          note,
          pluginRevisions: chosenPlugins.map(({ id, version }) => ({ id, version })),
          categoryRevision: chosenCategory ?? undefined,
          groupRevisions: chosenGroups.map(({ id, version }) => ({ id, version })),
        },
        true,
      );
      setResult(frozen);
      if (input.runtime) {
        await adminApi("POST", "/admin/api/releases/publish", { releaseId: frozen.releaseId });
        setResult(null);
        setReviewOpen(false);
        setMessage({ kind: "ok", text: "目录版本已发布。" });
      } else {
        setMessage({ kind: "ok", text: "审阅包已冻结。由管理员在本机终端执行下方命令。" });
      }
      router.refresh();
    } catch (error) {
      if (error instanceof AdminApiError) {
        if (Array.isArray(error.detail)) setIssues(error.detail);
        if (["RELEASE_DATA_INVALID", "RELEASE_NOT_FROZEN", "BASELINE_CHANGED", "REVISION_CONFLICT"].includes(error.code)) {
          setResult(null);
          router.refresh();
        }
      }
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      void queryClient.invalidateQueries({ queryKey: releaseHistoryKey });
      setBusy(false);
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    if (input.runtime) setReviewOpen(true);
    else void release();
  }

  const feedback = <>
    {issues.length ? <ul className="admin-form-error">{issues.map((issue, i) => <li key={i}>{issue.path}：{issue.message}</li>)}</ul> : null}
    {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
  </>;

  return (
    <form className="admin-stack" onSubmit={submit}>
      <section className="admin-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="admin-card-title">待发布草稿</h2>
            {input.runtime && <p className="admin-meta">{pending ? "有一个版本等待发布" : `已选择 ${selectedCount} 项`}</p>}
          </div>
          {input.runtime && (
            <Dialog open={reviewOpen} onOpenChange={open => { if (!busy) setReviewOpen(open); }}>
              <DialogTrigger asChild>
                <Button disabled={!canSubmit}>{pending ? "继续发布" : "发布所选草稿"}</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogTitle>确认发布</DialogTitle>
                <DialogDescription>{pending ? "继续发布已准备的目录版本。" : `将以下 ${selectedCount} 项变更发布到公开目录。`}</DialogDescription>
                {pending ? (
                  <p className="admin-meta">发布 ID <code>{pending.releaseId}</code>，影响 {pending.affectedPluginIds.length} 个插件</p>
                ) : (
                  <ul className="admin-list">
                    {chosenCategory && <li><span>分类定义与迁移</span><span>v{chosenCategory.version}</span></li>}
                    {chosenPlugins.map(plugin => <li key={plugin.id}><span>{plugin.name} <code>{plugin.pluginId}</code></span><span>v{plugin.version} {plugin.intent === "unpublish" ? "下架" : "发布"}</span></li>)}
                    {chosenGroups.map(group => <li key={group.id}><span>{group.name} <code>{group.groupId}</code></span><span>v{group.version} {group.deleted ? "移除分组" : "分组变更"}</span></li>)}
                  </ul>
                )}
                {feedback}
                {!pending && <label className="admin-field admin-mt">发布说明（可选）<Input value={note} maxLength={1000} disabled={busy} onChange={event => setNote(event.currentTarget.value)} /></label>}
                <div className="admin-row-actions justify-end">
                  <Button variant="outline" disabled={busy} onClick={() => setReviewOpen(false)}>返回</Button>
                  <Button waiting={busy} disabled={!canSubmit} onClick={release}>{busy ? "正在发布…" : "确认发布"}</Button>
                </div>
              </DialogContent>
            </Dialog>
          )}
        </div>
        {input.ready.plugins.length === 0 && input.ready.groups.length === 0 && !input.ready.category ? (
          <p className="admin-meta">没有待发布的草稿。编辑插件后点「加入发布」。</p>
        ) : null}
        <ul className="admin-list">
          {input.ready.category && <li>
            <label><input type="checkbox" checked={categorySelected} disabled={selectionDisabled} onChange={event => setCategorySelected(event.currentTarget.checked)} /> 分类定义与迁移</label>
            <span className="admin-meta">分类变更</span>
          </li>}
          {input.ready.plugins.map((plugin) => (
            <li key={plugin.id}>
              <label>
                <input type="checkbox" checked={plugins.includes(plugin.id)} disabled={selectionDisabled} onChange={() => toggle(plugins, setPlugins, plugin.id)} />{" "}
                {plugin.name} <code>{plugin.pluginId}</code>
              </label>
              <span className="admin-meta">{plugin.intent === "unpublish" ? "下架" : "发布"}</span>
            </li>
          ))}
          {input.ready.groups.map((group) => (
            <li key={group.id}>
              <label>
                <input type="checkbox" checked={groups.includes(group.id)} disabled={selectionDisabled} onChange={() => toggle(groups, setGroups, group.id)} />{" "}
                {group.name} <code>{group.groupId}</code>
              </label>
              <span className="admin-meta">{group.deleted ? "移除分组" : "分组变更"}</span>
            </li>
          ))}
        </ul>
      </section>
      {!input.runtime && <section className="admin-card">
        <label className="admin-field">固定完整 Git 提交（40 位）<Input value={commit} required pattern="[a-f0-9]{40}" onChange={event => setCommit(event.currentTarget.value)} /></label>
        <label className="admin-field">说明<Input value={note} maxLength={1000} disabled={selectionDisabled} onChange={event => setNote(event.currentTarget.value)} /></label>
        <p className="admin-meta">基线 {input.baselineReleaseId ?? "未建立"}。审阅包只冻结所选版本，发布前请核对差异与指纹。</p>
      </section>}
      {!reviewOpen && feedback}
      {!input.runtime && result ? (
        <section className="admin-card">
          <h2 className="admin-card-title">发布命令</h2>
          <p className="admin-meta">发布 ID <code>{result.releaseId}</code>，指纹 <code>{result.dataFingerprint.slice(0, 16)}</code>，影响 {result.affectedPluginIds.length} 个插件</p>
          <pre className="admin-command">{result.command}</pre>
        </section>
      ) : null}
      {!input.runtime && <div className="admin-row-actions">
        <Button type="submit" waiting={busy} disabled={!canSubmit}>冻结导出审阅包</Button>
      </div>}
    </form>
  );
}
