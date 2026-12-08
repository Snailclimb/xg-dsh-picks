"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { isCategoryId, resolveCategory, type CategoryDefinition } from "@/data/category-ids";
import { adminApi, AdminApiError, errorText } from "./api";

type Revision = { id: string; version: number; state: string };

export function CategoryDefinitions({ published, definitions, revision, counts, publicCounts }: {
  published: readonly CategoryDefinition[];
  definitions: readonly CategoryDefinition[];
  revision: Revision | null;
  counts: Record<string, number>;
  publicCounts: Record<string, number>;
}) {
  const router = useRouter();
  const [rows, setRows] = useState(definitions);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [newId, setNewId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const frozen = revision?.state === "frozen";
  const changed = JSON.stringify(rows) !== JSON.stringify(definitions);
  const active = rows.filter(row => !row.redirectTo);
  const permanentAliases = new Set(published.filter(row => row.redirectTo).map(row => row.id));
  const idTaken = rows.some(row => row.id === newId);
  const setField = (id: string, values: Partial<Omit<CategoryDefinition, "id">>) => {
    setRows(previous => previous.map(row => row.id === id ? { ...row, ...values } : row));
  };

  function move(id: string, by: -1 | 1) {
    const position = active.findIndex(row => row.id === id);
    const other = active[position + by];
    if (!other) return;
    const next = rows.slice();
    const from = next.findIndex(row => row.id === id);
    const to = next.findIndex(row => row.id === other.id);
    [next[from], next[to]] = [next[to], next[from]];
    setRows(next);
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (frozen || busy || idTaken || !isCategoryId(newId) || !newLabel.trim()) return;
    setRows(previous => [...previous, { id: newId, label: newLabel.trim(), task: "", redirectTo: null }]);
    setNewId("");
    setNewLabel("");
  }

  async function save(status: "editing" | "ready") {
    setBusy(true);
    setError("");
    try {
      await adminApi("PATCH", "/admin/api/categories", {
        revision: revision && { id: revision.id, version: revision.version },
        definitions: rows,
        status,
      });
      router.refresh();
    } catch (failure) {
      const issues = failure instanceof AdminApiError && Array.isArray(failure.detail) ? failure.detail : [];
      setError(issues.map(issue => issue.message).join("。") || errorText(failure));
      setBusy(false);
    }
  }

  return <section className="admin-card admin-mb" aria-labelledby="category-definition-title">
    <h2 className="admin-card-title" id="category-definition-title">分类定义</h2>
    <p className="admin-meta">分类 ID 用于旧链接，创建后可改名称。停用需要选择接收分类，发布时一并迁移。</p>
    <p role="status" className="admin-meta">{frozen ? "已冻结，等待发布" : revision?.state === "ready" ? "待发布，可在目录发布页选择" : revision ? "已保存分类草稿" : "显示已发布的分类定义"}</p>
    <fieldset disabled={frozen || busy} className="admin-category-fieldset">
      <ol className="admin-category-definition-list">
        {rows.map(row => {
          const position = active.findIndex(category => category.id === row.id);
          const target = targets[row.id] ?? "";
          const destination = resolveCategory(rows, row.id);
          return <li key={row.id}>
            <div className="admin-category-definition-fields">
              <label className="admin-field">分类名称
                <input aria-label={row.id + " 分类名称"} value={row.label} maxLength={30}
                  onChange={event => setField(row.id, { label: event.currentTarget.value })} disabled={Boolean(row.redirectTo)} />
              </label>
              <label className="admin-field">首页说明
                <input aria-label={row.id + " 首页说明"} value={row.task} maxLength={60}
                  onChange={event => setField(row.id, { task: event.currentTarget.value })} disabled={Boolean(row.redirectTo)} />
              </label>
            </div>
            <div className="admin-meta"><code>{row.id}</code> · {counts[row.id] ?? 0} 个后台条目 · {publicCounts[row.id] ?? 0} 个公开插件</div>
            <div className="admin-category-definition-actions">
              {row.redirectTo ? <>
                <span className="admin-meta">{permanentAliases.has(row.id) ? "已停用" : "待停用"}，旧链接指向「{destination?.label ?? row.redirectTo}」</span>
                {!permanentAliases.has(row.id) && <button type="button" className="admin-filter-button" onClick={() => setField(row.id, { redirectTo: null })}>撤销停用</button>}
              </> : <>
                <button type="button" className="admin-filter-button" aria-label={row.label + " 上移"} disabled={position === 0} onClick={() => move(row.id, -1)}>上移</button>
                <button type="button" className="admin-filter-button" aria-label={row.label + " 下移"} disabled={position === active.length - 1} onClick={() => move(row.id, 1)}>下移</button>
                <select aria-label={row.id + " 接收分类"} value={target} disabled={active.length <= 1}
                  onChange={event => setTargets(previous => ({ ...previous, [row.id]: event.target.value }))}>
                  <option value="">选择接收分类</option>
                  {active.filter(category => category.id !== row.id).map(category => <option key={category.id} value={category.id}>{category.label}</option>)}
                </select>
                <button type="button" className="admin-filter-button" aria-label={"停用 " + row.label}
                  disabled={!active.some(category => category.id === target && category.id !== row.id)} onClick={() => setField(row.id, { redirectTo: target })}>停用</button>
              </>}
            </div>
          </li>;
        })}
      </ol>
      <form className="admin-filters" onSubmit={add}>
        <input aria-label="新增分类名称" placeholder="新增分类名称" value={newLabel} maxLength={30} required onChange={event => setNewLabel(event.currentTarget.value)} />
        <input aria-label="新增分类 ID" placeholder="分类 ID，如 ai-tools" value={newId} pattern="[a-z][a-z0-9]*(-[a-z0-9]+)*" maxLength={40} required onChange={event => setNewId(event.currentTarget.value)} />
        <button type="submit" className="admin-filter-button" disabled={!newLabel.trim() || !isCategoryId(newId) || idTaken}>加入草稿</button>
        {idTaken && <span className="admin-meta">这个分类 ID 已使用</span>}
      </form>
      <div className="admin-row-actions">
        <button type="button" className="admin-filter-button" disabled={!changed} onClick={() => void save("editing")}>保存分类草稿</button>
        <button type="button" className="admin-filter-button" disabled={!changed && revision?.state !== "editing"} onClick={() => void save("ready")}>保存并标记待发布</button>
      </div>
    </fieldset>
    {error && <p role="alert" className="admin-form-error">{error}</p>}
  </section>;
}
