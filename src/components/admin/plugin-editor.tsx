"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AdminCatalogIcon } from "./catalog-icon";
import type { Category } from "@/data/catalog-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminApi, errorText } from "./api";
import { AdminMarkdownField } from "./markdown-field";
import { editorPayload, editorSnapshot, type EditorSnapshot } from "./plugin-editor-payload";

type Fields = Record<string, unknown>;
type Mapping = Record<string, unknown> | null;

export function PluginEditor(input: {
  pluginId: string;
  version: number;
  initialFields: Fields;
  initialMapping: Mapping;
  initialIcon: { kind: "icon"; key: string } | { kind: "logo"; sha256: string; [key: string]: unknown } | null;
  iconKeys: readonly string[];
  categories: readonly { id: string; label: string }[];
  isAdmin: boolean;
  hasBaseline: boolean;
  initialIntent: string;
  initialState: string | null;
  directIntroduction?: { releaseId: string; summary: string; shortDescription: string; introImageUrl: string };
}) {
  const client = useQueryClient();
  const router = useRouter();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const sourceRef = useRef<HTMLDetailsElement>(null);
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const iconRef = useRef<HTMLDetailsElement>(null);
  const [initial] = useState(() => editorSnapshot(input.initialFields, input.initialMapping, input.initialIcon));
  const [fields, setFields] = useState<Fields>(initial.fields);
  const [mapping, setMapping] = useState<Mapping>(initial.mapping);
  const [icon, setIcon] = useState(input.initialIcon);
  const [iconKey, setIconKey] = useState(input.initialIcon?.kind === "icon" ? input.initialIcon.key : input.iconKeys[0]);
  const [version, setVersion] = useState(input.version);
  const [intent, setIntent] = useState(input.initialIntent);
  const [draftState, setDraftState] = useState(input.initialState);
  const [publicIntro, setPublicIntro] = useState(input.directIntroduction);
  const [introMessage, setIntroMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const [reason, setReason] = useState("");
  const [saved, setSaved] = useState<EditorSnapshot>(initial);
  const snapshot = { fields, mapping, icon };
  const dirty = JSON.stringify(snapshot) !== JSON.stringify(saved);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    const confirmNavigation = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const destination = new URL(link.href, window.location.href);
      if (destination.origin === window.location.origin && destination.pathname === window.location.pathname && destination.search === window.location.search) return;
      if (!window.confirm("有未保存的修改，离开页面将丢失这些修改。确定离开吗？")) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", confirmNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", confirmNavigation, true);
    };
  }, [dirty]);
  const [logo, setLogo] = useState<File | null>(null);
  const [logoMeta, setLogoMeta] = useState({
    sourceUrl: "", sourceLabel: "", basis: "", checkedAt: new Date().toISOString().slice(0, 10),
  });

  function set(key: string, value: unknown) {
    setFields((current) => ({ ...current, [key]: value }));
  }
  function setMap(key: string, value: unknown) {
    setMapping((current) => ({ ...(current ?? {}), [key]: value }));
  }
  function text(key: string) {
    const value = fields[key];
    return typeof value === "string" ? value : "";
  }
  function mapText(key: string) {
    const value = mapping?.[key];
    return typeof value === "string" ? value : "";
  }
  const npm = (mapping?.npm ?? { state: "unknown", name: null, note: "", checkedAt: new Date().toISOString().slice(0, 10) }) as Record<string, unknown>;
  const install = (fields.install ?? {}) as Record<string, unknown>;
  const intro = {
    summary: text("summary").trim(),
    shortDescription: text("shortDescription").trim(),
    introImageUrl: text("introImageUrl").trim(),
  };
  const canSaveIntro = Boolean(publicIntro && !busy && draftState !== "frozen" && intro.summary &&
    (publicIntro.summary !== intro.summary || publicIntro.shortDescription !== intro.shortDescription || publicIntro.introImageUrl !== intro.introImageUrl));

  async function saveIntroduction() {
    if (!publicIntro || !canSaveIntro) return;
    setBusy(true);
    setIntroMessage(null);
    try {
      const result = await adminApi<{ releaseId: string; draft: { version: number; state: string } | null }>(
        "PATCH", "/admin/api/plugins/" + encodeURIComponent(input.pluginId) + "/introduction", {
          baselineReleaseId: publicIntro.releaseId,
          draftVersion: version,
          fields: {
            summary: intro.summary,
            shortDescription: intro.shortDescription || null,
            introImageUrl: intro.introImageUrl || null,
          },
        }, true,
      );
      setPublicIntro({ ...intro, releaseId: result.releaseId });
      setVersion(result.draft?.version ?? 0);
      setDraftState(result.draft?.state ?? null);
      setFields(current => ({ ...current, ...intro }));
      setSaved(current => ({ ...current, fields: { ...current.fields, ...intro } }));
      setIntroMessage({ kind: "ok", text: "介绍已保存，公开页面已生效。" });
      void client.invalidateQueries({ queryKey: ["plugin-cards"] });
      void client.invalidateQueries({ queryKey: ["baseline-options"] });
      router.refresh();
    } catch (error) {
      const detail = extractIssues(error).find(issue => issue.path === "introImageUrl" || issue.path === "shortDescription");
      setIntroMessage({ kind: "error", text: detail?.message ?? errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  async function save(status: "editing" | "ready") {
    const tags = [text("tag0").trim(), text("tag1").trim()];
    const command = String(install.command ?? "").trim();
    const environment = String(install.environment ?? "").trim();
    if (Boolean(tags[0]) !== Boolean(tags[1]) || Boolean(command) !== Boolean(environment)) {
      if (detailsRef.current) detailsRef.current.open = true;
      setMessage({ kind: "error", text: "请填写完整的两个标签和安装命令及环境，或将对应项目全部留空。" });
      return;
    }
    setBusy(true);
    setMessage(null);
    setIssues([]);
    try {
      const result = await adminApi<{ draft: { version: number; state: string } }>(
        "PATCH", "/admin/api/plugins/" + encodeURIComponent(input.pluginId) + "/draft",
        { version, ...editorPayload(snapshot, saved), status },
      );
      setVersion(result.draft.version);
      setDraftState(result.draft.state);
      setSaved(snapshot);
      setMessage({ kind: "ok", text: status === "ready" ? "已保存，等待发布。" : "草稿已保存。" });
      void client.invalidateQueries({ queryKey: ["plugin-cards"] });
      void client.invalidateQueries({ queryKey: ["baseline-options"] });
      router.refresh();
    } catch (error) {
      const validationIssues = extractIssues(error);
      setIssues(validationIssues);
      if (validationIssues.length) {
        if (detailsRef.current) detailsRef.current.open = true;
        if (advancedRef.current) advancedRef.current.open = true;
        if (sourceRef.current) sourceRef.current.open = true;
        if (iconRef.current) iconRef.current.open = true;
      }
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  async function upload() {
    if (!logo) return;
    setBusy(true);
    setMessage(null);
    try {
      const query = new URLSearchParams(logoMeta).toString();
      const response = await fetch("/admin/api/logos?" + query, {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": logo.type }, body: logo,
      });
      const data = await response.json().catch(() => null) as { sha256?: string; error?: string } | null;
      if (!response.ok || !data?.sha256) throw new Error(data?.error ?? "UPLOAD_FAILED");
      setIcon({
        kind: "logo", sha256: data.sha256, path: "", sourceUrl: logoMeta.sourceUrl,
        sourceLabel: logoMeta.sourceLabel, basis: logoMeta.basis, checkedAt: logoMeta.checkedAt,
      });
      setMessage({ kind: "ok", text: "Logo 已清洗并登记，保存草稿后生效。" });
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  async function action(kind: "unpublish" | "restore") {
    if (dirty) {
      setMessage({ kind: "error", text: "请先保存当前修改，再操作发布状态。" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await adminApi<{ draft: { version: number; state: string } }>("POST",
        "/admin/api/plugins/" + encodeURIComponent(input.pluginId) + "/actions",
        { action: kind, version, reason });
      setVersion(result.draft.version);
      setDraftState(result.draft.state);
      setIntent(kind === "unpublish" ? "unpublish" : "publish");
      setMessage({ kind: "ok", text: kind === "unpublish" ? "已加入下架草稿，需随发布生效。" : "已加入恢复草稿。" });
      void client.invalidateQueries({ queryKey: ["plugin-cards"] });
      void client.invalidateQueries({ queryKey: ["baseline-options"] });
      router.refresh();
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-editor-simple">
      <div className="admin-stack admin-editor-content">
      <section className="admin-card" aria-labelledby="plugin-introduction-editor">
        <h2 className="admin-card-title" id="plugin-introduction-editor">插件介绍</h2>
        {publicIntro && <p className="admin-section-description">保存后直接更新公开页面上的插件介绍。</p>}
        <div className="admin-form-grid">
          <label className="admin-field admin-field-wide">
            一句话介绍
            <Input maxLength={120} disabled={busy || draftState === "frozen"} value={text("shortDescription")} onChange={(event) => set("shortDescription", event.currentTarget.value)} />
            <small>显示在列表卡片和详情页标题下方，留空时沿用中文介绍。</small>
          </label>
          <AdminMarkdownField
            className="admin-field admin-field-wide"
            label="中文介绍"
            rows={5}
            maxLength={3000}
            disabled={busy || draftState === "frozen"}
            value={text("summary")}
            onChange={(next) => set("summary", next)}
            previewClassName="plugin-overview"
            headingLevel="h3"
          />
          <label className="admin-field admin-field-wide">介绍代表图地址<input type="url" disabled={busy || draftState === "frozen"} value={text("introImageUrl")} onChange={(event) => set("introImageUrl", event.currentTarget.value)} /></label>
        </div>
        {publicIntro && <div className="admin-row-actions">
          <Button disabled={!canSaveIntro} onClick={() => { void saveIntroduction(); }}>保存介绍</Button>
          {introMessage && <p className={introMessage.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{introMessage.text}</p>}
        </div>}
      </section>
      <div className="admin-content-edit-layout">
      <section className="admin-card" id="plugin-details">
        <h2 className="admin-card-title">目录展示</h2>
        <p className="admin-section-description">分类和标签随目录发布生效。</p>
        <div className="admin-form-grid">
          <label className="admin-field">分类
            <select value={text("category")} onChange={(event) => set("category", event.currentTarget.value)}>
              <option value="">未选择</option>
              {input.categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
            </select>
          </label>
          <label className="admin-field">标签 1<Input value={text("tag0")} onChange={(event) => set("tag0", event.currentTarget.value)} /></label>
          <label className="admin-field">标签 2<Input value={text("tag1")} onChange={(event) => set("tag1", event.currentTarget.value)} /></label>
        </div>
        <details className="admin-editor-more" ref={detailsRef}>
          <summary>其他资料与安装信息</summary>
          <p className="admin-section-description">别名、使用条件、安装方式和资料核对信息。</p>
          <div className="admin-form-grid">
          <label className="admin-field">名称<Input value={text("name")} onChange={(event) => set("name", event.currentTarget.value)} /></label>
          <label className="admin-field">作者<Input value={text("author")} onChange={(event) => set("author", event.currentTarget.value)} /></label>
          <label className="admin-field">别名（每行一个）<textarea rows={3} value={text("aliases")} onChange={(event) => set("aliases", event.currentTarget.value)} /></label>
          <label className="admin-field">平台与入口<Input value={text("platforms")} onChange={(event) => set("platforms", event.currentTarget.value)} /></label>
          <label className="admin-field">费用<Input value={text("cost")} onChange={(event) => set("cost", event.currentTarget.value)} /></label>
          <label className="admin-field">前置条件<Input value={text("requirements")} onChange={(event) => set("requirements", event.currentTarget.value)} /></label>
          <label className="admin-field">已知限制<Input value={text("limitations")} onChange={(event) => set("limitations", event.currentTarget.value)} /></label>
          <label className="admin-field">安装命令<Input value={String(install.command ?? "")} onChange={(event) => set("install", { ...install, command: event.currentTarget.value })} /></label>
          <label className="admin-field">安装环境<Input value={String(install.environment ?? "")} onChange={(event) => set("install", { ...install, environment: event.currentTarget.value })} /></label>
          <label className="admin-field">精选标记<Input value={text("featured")} onChange={(event) => set("featured", event.currentTarget.value)} /></label>
          <label className="admin-field">资料来源<Input value={text("infoSource")} onChange={(event) => set("infoSource", event.currentTarget.value)} /></label>
          <label className="admin-field">作者固定提交文档<Input value={text("sourceDocUrl")} onChange={(event) => set("sourceDocUrl", event.currentTarget.value)} /></label>
          <label className="admin-field">核对日期<Input type="date" value={text("sourceCheckedAt")} onChange={(event) => set("sourceCheckedAt", event.currentTarget.value)} /></label>
          </div>
        </details>
      </section>

      <aside className="admin-edit-preview" aria-label="目录卡片预览">
        <p className="admin-meta">卡片预览 · 未保存的修改也会显示</p>
        <article className="admin-catalog-card">
          <div className="admin-catalog-card-head"><AdminCatalogIcon id={input.pluginId} category={(text("category") || "interface") as Category} repositoryUrl={mapText("repositoryUrl")} /><div><h2>{text("name") || input.pluginId}</h2><p className="admin-meta">{text("author")}</p></div></div>
          <p className="admin-catalog-summary">{intro.shortDescription || text("summary") || "填写摘要后，这里会显示插件介绍。"}</p>
          <div className="admin-catalog-tags"><span>{input.categories.find(category => category.id === text("category"))?.label ?? "未分类"}</span>{[text("tag0"), text("tag1")].filter(Boolean).map((tag, i) => <span key={i}>{tag}</span>)}</div>
        </article>
      </aside>
      </div>

      <details className="admin-card admin-editor-disclosure admin-advanced-settings" ref={advancedRef}>
        <summary>高级维护<span>来源映射与图标，通常无需修改</span></summary>
      <details className="admin-card admin-editor-disclosure" id="plugin-source" ref={sourceRef}>
        <summary>来源映射<span>仓库、跟踪文件与 npm 信息</span></summary>
        <p className="admin-section-description">记录仓库及跟踪文件，供后续核对与更新使用。</p>
        <div className="admin-form-grid">
          <label className="admin-field">作者仓库<Input value={mapText("repositoryUrl")} onChange={(event) => setMap("repositoryUrl", event.currentTarget.value)} /></label>
          <label className="admin-field">数值仓库 ID<Input value={String(mapping?.repoId ?? "")} inputMode="numeric" onChange={(event) => setMap("repoId", event.currentTarget.value)} /></label>
          <label className="admin-field">插件子路径<Input value={mapText("subpath")} onChange={(event) => setMap("subpath", event.currentTarget.value)} /></label>
          <label className="admin-field">跟踪文件（每行一个）<textarea rows={3} value={mapText("files")} onChange={(event) => setMap("files", event.currentTarget.value)} /></label>
          <label className="admin-field">仓库内文档<Input value={mapText("documentation")} onChange={(event) => setMap("documentation", event.currentTarget.value)} /></label>
          <label className="admin-field">跟踪分支<Input value={mapText("branch")} onChange={(event) => setMap("branch", event.currentTarget.value)} /></label>
          <label className="admin-field">npm 状态
            <select value={String(npm.state)} onChange={(event) => setMap("npm", { ...npm, state: event.currentTarget.value, ...(event.currentTarget.value === "confirmed" ? {} : { name: null }) })}>
              <option value="confirmed">已确认</option><option value="unknown">待确认</option><option value="none">无公开 npm 包</option>
            </select>
          </label>
          {String(npm.state) === "confirmed" ? <label className="admin-field">npm 包名<Input value={String(npm.name ?? "")} onChange={(event) => setMap("npm", { ...npm, name: event.currentTarget.value })} /></label> : null}
          <label className="admin-field">映射依据<Input value={String(npm.note ?? "")} onChange={(event) => setMap("npm", { ...npm, note: event.currentTarget.value })} /></label>
          <label className="admin-field">核对日期<Input type="date" value={String(npm.checkedAt ?? "")} onChange={(event) => setMap("npm", { ...npm, checkedAt: event.currentTarget.value })} /></label>
        </div>
      </details>

      <details className="admin-card admin-editor-disclosure" id="plugin-icon" ref={iconRef}>
        <summary>图标与 Logo<span>{icon ? icon.kind === "logo" ? "已上传 Logo" : "代表图：" + icon.key : "未设置"}</span></summary>
        <p className="admin-meta">当前：{icon ? icon.kind === "logo" ? "上传 Logo " + icon.sha256.slice(0, 12) : "代表图 " + icon.key : "未设置"}</p>
        <div className="admin-form-grid">
          <label className="admin-field">代表图
            <select value={iconKey} onChange={(event) => { setIconKey(event.currentTarget.value); setIcon({ kind: "icon", key: event.currentTarget.value }); }}>
              {input.iconKeys.map((key) => <option key={key} value={key}>{key}</option>)}
            </select>
          </label>
          <label className="admin-field">Logo 文件（PNG/WebP）<input type="file" accept="image/png,image/webp" onChange={(event) => setLogo(event.currentTarget.files?.[0] ?? null)} /></label>
          <label className="admin-field">来源 URL<Input value={logoMeta.sourceUrl} onChange={(event) => setLogoMeta({ ...logoMeta, sourceUrl: event.currentTarget.value })} /></label>
          <label className="admin-field">来源说明<Input value={logoMeta.sourceLabel} onChange={(event) => setLogoMeta({ ...logoMeta, sourceLabel: event.currentTarget.value })} /></label>
          <label className="admin-field">使用依据<Input value={logoMeta.basis} onChange={(event) => setLogoMeta({ ...logoMeta, basis: event.currentTarget.value })} /></label>
          <label className="admin-field">核对日期<Input type="date" value={logoMeta.checkedAt} onChange={(event) => setLogoMeta({ ...logoMeta, checkedAt: event.currentTarget.value })} /></label>
        </div>
        <div className="admin-row-actions">
          <Button variant="outline" onClick={() => { void upload(); }} waiting={busy} disabled={!logo || !logoMeta.sourceUrl || !logoMeta.sourceLabel || !logoMeta.basis}>清洗并登记 Logo</Button>
        </div>
      </details>

      </details>

      {intent === "unpublish" ? <p className="admin-note" role="status">当前草稿将随发布下架此插件。保存资料不会取消下架；如需继续发布，请在发布控制中选择恢复。</p> : null}
      {issues.length ? <ul className="admin-form-error">{issues.map((issue) => <li key={issue.path}>{issue.path}：{issue.message}</li>)}</ul> : null}
      {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
      <div className="admin-save-bar">
        <span className="admin-save-status" role="status">{dirty ? "有未保存的修改" : draftState === "ready" ? "待发布" : draftState === "frozen" ? "发布处理中" : draftState ? "草稿已保存" : "没有未保存的修改"}</span>
        {draftState !== "frozen" && <Button variant="outline" waiting={busy} disabled={busy} onClick={() => { void save("editing"); }}>保存草稿</Button>}
        {input.isAdmin && draftState === "ready" && !dirty
          ? <Button asChild><Link href={"/admin/releases?plugin=" + encodeURIComponent(input.pluginId)}>去发布</Link></Button>
          : draftState !== "frozen" && <Button waiting={busy} disabled={busy} onClick={() => { void save("ready"); }}>{draftState === "ready" ? "更新待发布稿" : "加入发布"}</Button>}
      </div>

      {input.isAdmin && input.hasBaseline ? (
        <details className="admin-card admin-editor-disclosure" id="plugin-publication">
          <summary>发布控制<span>下架或恢复插件</span></summary>
          <p className="admin-section-description">操作会加入草稿，随下一次发布生效。</p>
          <label className="admin-field">原因<Input value={reason} onChange={(event) => setReason(event.currentTarget.value)} /></label>
          <div className="admin-row-actions">
            <Button variant="outline" disabled={!reason} waiting={busy} onClick={() => { void action("unpublish"); }}>下架（随发布生效）</Button>
            <Button variant="outline" disabled={!reason} waiting={busy} onClick={() => { void action("restore"); }}>恢复</Button>
          </div>
        </details>
      ) : null}
      </div>
    </div>
  );
}

function extractIssues(error: unknown): { path: string; message: string }[] {
  if (error && typeof error === "object" && "detail" in error) {
    const detail = (error as { detail?: unknown }).detail;
    if (Array.isArray(detail)) return detail.filter((item): item is { path: string; message: string } =>
      !!item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string");
  }
  return [];
}
