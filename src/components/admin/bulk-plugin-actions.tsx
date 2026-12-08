"use client";

import { createContext, useContext, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { AdminApiError, adminApi, errorText } from "./api";

const Selection = createContext<{ ids: string[]; disabled: boolean; toggle: (id: string) => void } | null>(null);

export function PluginSelection({ id, name }: { id: string; name: string }) {
  const selection = useContext(Selection);
  if (!selection) return null;
  return <label className="admin-inline-stats admin-plugin-select">
    <input type="checkbox" aria-label={"选择 " + name} checked={selection.ids.includes(id)}
      disabled={selection.disabled} onChange={() => selection.toggle(id)} />选择
  </label>;
}

export function BulkPluginActions({ rows, children }: { rows: { id: string; canUnpublish: boolean }[]; children: ReactNode }) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [selected, setSelected] = useState<string[]>([]);
  const [action, setAction] = useState<"unpublish" | "delete">("unpublish");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [message, setMessage] = useState("");
  const selectedRows = rows.filter(row => selected.includes(row.id));
  const ids = selectedRows.map(row => row.id);
  const unpublishIds = selectedRows.filter(row => row.canUnpublish).map(row => row.id);
  const deleting = action === "delete";
  const actionIds = deleting ? ids : unpublishIds;
  const tooMany = ids.length > 50;

  function open(next: typeof action) {
    setAction(next);
    setProblem("");
    setPassword("");
    setMessage("");
    dialog.current?.showModal();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !actionIds.length) return;
    setPending(true);
    setProblem("");
    try {
      await adminApi("POST", "/admin/api/plugins/bulk", {
        action, pluginIds: actionIds, ...(deleting ? { currentPassword: password } : {}),
      }, true);
      dialog.current?.close();
      setSelected([]);
      setMessage(deleting ? `已永久删除 ${actionIds.length} 个插件。` : `已下架 ${actionIds.length} 个插件。`);
      await client.invalidateQueries({ queryKey: ["plugin-cards"] });
      void client.invalidateQueries({ queryKey: ["baseline-options"] });
    } catch (error) {
      const issue = error instanceof AdminApiError && Array.isArray(error.detail) ? error.detail[0]?.message : undefined;
      setProblem(typeof issue === "string" ? issue : errorText(error));
    } finally {
      setPassword("");
      setPending(false);
    }
  }

  return <Selection.Provider value={{ ids, disabled: pending, toggle: id => {
    setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  } }}>
    <div className="admin-inline-stats admin-mb">
      <label className="admin-inline-stats"><input type="checkbox" checked={ids.length === rows.length}
        disabled={pending} onChange={event => setSelected(event.target.checked ? rows.map(row => row.id) : [])} />全选已显示</label>
      <span className="admin-meta">已选 {ids.length} 项</span>
      <Button variant="outline" disabled={!unpublishIds.length || unpublishIds.length > 50 || pending} onClick={() => open("unpublish")}>批量下架</Button>
      <Button variant="ghost" className="admin-card-remove" disabled={!ids.length || tooMany || pending} onClick={() => open("delete")}>永久删除</Button>
      {tooMany && <span className="admin-meta">每次最多操作 50 项，请减少选择。</span>}
      <span role="status" className="admin-meta">{message}</span>
    </div>
    <dialog ref={dialog} className="admin-card admin-remove-dialog" aria-labelledby={title} onClose={() => setPassword("")}
      onCancel={event => { if (pending) event.preventDefault(); }}>
      <form className="admin-stack" onSubmit={submit}>
        <h2 className="admin-card-title" id={title}>{deleting ? "永久删除" : "下架"} {actionIds.length} 个插件？</h2>
        <p className="admin-meta">{deleting
          ? "将清除这些插件的目录资料、草稿和社区记录。目录回退也无法恢复。"
          : "插件会从前台目录移除，后台资料和社区记录会保留。"}</p>
        {deleting && <label className="admin-field">管理员密码
          <input type="password" autoComplete="current-password" required maxLength={128}
            value={password} disabled={pending} onChange={event => setPassword(event.target.value)} />
        </label>}
        {problem && <p role="alert" className="admin-bad">{problem}</p>}
        <div className="admin-remove-dialog-actions">
          <Button variant="outline" disabled={pending} onClick={() => dialog.current?.close()}>取消</Button>
          <Button type="submit" className="admin-remove-confirm" waiting={pending} disabled={pending || (deleting && !password)}>
            {deleting ? "确认永久删除" : "确认批量下架"}
          </Button>
        </div>
      </form>
    </dialog>
    {children}
  </Selection.Provider>;
}
