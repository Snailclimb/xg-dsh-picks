"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PluginPicker, type PluginOption } from "./plugin-picker";
import { AdminApiError, adminApi, errorText, lines } from "./api";

export function GroupEditor(input: {
  isNew: boolean;
  groupId: string;
  version: number;
  initialFields: {
    name?: string;
    kind?: string;
    publicationMode?: "suite" | "independent";
    installationEvidence?: string;
    parentPluginId?: string;
    memberIds?: string[];
    standaloneIds?: string[];
    sources?: string[];
    reason?: string;
  };
  plugins: readonly PluginOption[];
}) {
  const router = useRouter();
  const [groupId, setGroupId] = useState(input.groupId);
  const [name, setName] = useState(input.initialFields.name ?? "");
  const [kind, setKind] = useState(input.initialFields.kind ?? "suite");
  const [publicationMode, setPublicationMode] = useState(input.initialFields.publicationMode ?? "");
  const [installationEvidence, setInstallationEvidence] = useState(input.initialFields.installationEvidence ?? "");
  const [parentPluginId, setParentPluginId] = useState(input.initialFields.parentPluginId ?? "");
  const [members, setMembers] = useState((input.initialFields.memberIds ?? []).join("\n"));
  const [standalone, setStandalone] = useState((input.initialFields.standaloneIds ?? []).join("\n"));
  const [sources, setSources] = useState((input.initialFields.sources ?? []).join("\n"));
  const [reason, setReason] = useState(input.initialFields.reason ?? "");
  const [deleteReason, setDeleteReason] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const [version, setVersion] = useState(input.version);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const snapshot = JSON.stringify({ groupId, name, kind, publicationMode, installationEvidence, parentPluginId, members, standalone, sources, reason });
  const [saved, setSaved] = useState(snapshot);
  useEffect(() => {
    if (snapshot === saved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    const navigation = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (link.href !== window.location.href && !window.confirm("分组有未保存的修改，确定离开吗？")) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn); document.addEventListener("click", navigation, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", navigation, true); };
  }, [snapshot, saved]);

  async function save(status: "editing" | "ready") {
    if (!/^[a-z0-9][a-z0-9-]{0,119}$/.test(groupId)) {
      setMessage({ kind: "error", text: "分组 ID 只能使用小写字母、数字和连字符。" });
      return;
    }
    if (status === "ready" && (!publicationMode || !installationEvidence.trim() || (publicationMode === "suite" && (kind !== "suite" || !parentPluginId)))) {
      setMessage({ kind: "error", text: "请确认收录方式和安装依据；统一套件还需选择套件类型及主插件。" });
      return;
    }
    setBusy(true);
    setMessage(null);
    setIssues([]);
    try {
      const fields: Record<string, unknown> = {
        id: groupId,
        name,
        kind,
        memberIds: lines(members),
        sources: lines(sources),
        reason,
      };
      if (publicationMode) fields.publicationMode = publicationMode;
      if (installationEvidence.trim()) fields.installationEvidence = installationEvidence.trim();
      if (kind === "suite" && parentPluginId) fields.parentPluginId = parentPluginId;
      if (kind === "suite" && lines(standalone).length) fields.standaloneIds = lines(standalone);
      const result = await adminApi<{ group: { version: number } }>("PUT", "/admin/api/groups/" + encodeURIComponent(groupId) + "/draft",
        { version, fields, status });
      setVersion(result.group.version);
      setSaved(snapshot);
      setMessage({ kind: "ok", text: status === "ready" ? "分组已就绪。" : "分组草稿已保存。" });
      if (input.isNew) router.replace("/admin/groups/" + encodeURIComponent(groupId));
      router.refresh();
    } catch (error) {
      if (error instanceof AdminApiError && Array.isArray(error.detail)) setIssues(error.detail.map(item => String(item.message ?? "请检查分组资料")));
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await adminApi<{ group: { version: number } }>("DELETE", "/admin/api/groups/" + encodeURIComponent(groupId) + "/draft",
        { version, reason: deleteReason });
      setVersion(result.group.version);
      setMessage({ kind: "ok", text: "已移除分组，版本 " + result.group.version + "。需随发布生效。" });
      router.refresh();
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-stack">
      <section className="admin-card">
        <h2 className="admin-card-title">分组资料</h2>
        <p className="admin-section-description">先选择收录方式，再按名称添加插件。统一安装的套件只展示主插件；可独立安装的产品分别收录。</p>
        <div className="admin-form-grid">
          <label className="admin-field admin-field-wide">分组名称<Input value={name} onChange={event => { setName(event.currentTarget.value); if (input.isNew && !groupId) setGroupId("group-" + crypto.randomUUID().slice(0, 8)); }} /></label>
          <label className="admin-field">安装与收录方式
            <select value={publicationMode} onChange={event => { setPublicationMode(event.currentTarget.value); if (event.currentTarget.value === "suite") setKind("suite"); else if (input.isNew && event.currentTarget.value === "independent") setKind("repository"); }}>
              <option value="">待确认</option>
              <option value="suite">统一套件：成员不单独展示和计数</option>
              <option value="independent">独立插件：分别展示和计数</option>
            </select>
          </label>
          <div className="admin-field-wide">
            {kind === "suite" && <PluginPicker label="主插件（统一安装入口）" options={input.plugins} single selected={parentPluginId ? [parentPluginId] : []} excluded={[...lines(members), ...lines(standalone)]} onChange={ids => setParentPluginId(ids[0] ?? "")} />}
            <PluginPicker label="分组成员" options={input.plugins} selected={lines(members)} excluded={[parentPluginId, ...lines(standalone)]} onChange={ids => setMembers(ids.join("\n"))} />
            {kind === "suite" && <details className="admin-editor-more" open={lines(standalone).length > 0 ? true : undefined}><summary>独立收录的例外</summary><p className="admin-meta">仅用于能够独立安装的条目，需在安装依据中说明。</p><PluginPicker label="独立插件" options={input.plugins} selected={lines(standalone)} excluded={[parentPluginId, ...lines(members)]} onChange={ids => setStandalone(ids.join("\n"))} /></details>}
          </div>
          <label className="admin-field admin-field-wide">安装依据<textarea rows={3} value={installationEvidence} onChange={event => setInstallationEvidence(event.currentTarget.value)} placeholder="说明统一安装入口，或每个插件如何独立安装和使用。" /></label>
          <label className="admin-field admin-field-wide">证据链接（固定提交，每行一个）<textarea rows={3} value={sources} onChange={(event) => setSources(event.currentTarget.value)} /></label>
          <label className="admin-field admin-field-wide">关系说明<textarea rows={3} value={reason} onChange={(event) => setReason(event.currentTarget.value)} /></label>
        </div>
        <details className="admin-editor-more"><summary>分组标识与展示形式</summary><div className="admin-form-grid">
          <label className="admin-field">分组 ID<Input value={groupId} readOnly={!input.isNew} onChange={event => setGroupId(event.currentTarget.value)} /></label>
          <label className="admin-field">展示形式<select value={kind} onChange={event => setKind(event.currentTarget.value)} disabled={publicationMode === "suite"}><option value="suite">套件</option><option value="repository">同仓库集合</option></select></label>
        </div></details>
        <p className="admin-meta">下架插件造成缺父级或缺成员时，发布会被阻断；可在同一批移除分组或用成员修正。</p>
      </section>
      {issues.length > 0 && <ul className="admin-form-error">{issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
      {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
      <div className="admin-save-bar">
        <span className="admin-save-status">{snapshot !== saved ? "有未保存的修改" : "已保存"} · 随目录发布生效</span>
        <Button variant="outline" waiting={busy} onClick={() => { void save("editing"); }}>保存草稿</Button>
        <Button waiting={busy} onClick={() => { void save("ready"); }}>保存并待发布</Button>
      </div>
      {!input.isNew ? (
        <section className="admin-card">
          <h2 className="admin-card-title">移除分组</h2>
          <label className="admin-field">原因<Input value={deleteReason} onChange={(event) => setDeleteReason(event.currentTarget.value)} /></label>
          <div className="admin-row-actions">
            <Button variant="outline" disabled={!deleteReason || snapshot !== saved} waiting={busy} onClick={() => { void remove(); }}>随发布移除</Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
