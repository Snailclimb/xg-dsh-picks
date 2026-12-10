"use client";

import { lazy, Suspense, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { adminApi, errorText } from "./api";
import { AdminMarkdownField } from "./markdown-field";
import { Button } from "../ui/button";

const MarkdownBody = lazy(() => import("../markdown-body"));

export function UpdateAnnouncement({ plugins }: { plugins: { id: string; name: string }[] }) {
  const router = useRouter();
  const [input, setInput] = useState({ pluginId: plugins[0]?.id ?? "", title: "", body: "", sourceUrl: "" });
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [published, setPublished] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  async function publish() {
    if (busy || published) return;
    const body = JSON.stringify(input);
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    setBusy(true); setProblem("");
    try {
      await adminApi("POST", "/admin/api/updates", input, attempt.current.key);
      setPublished(true); router.refresh();
    } catch (error) { setProblem(errorText(error)); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent) { event.preventDefault(); setPreview(true); }
  return <section className="admin-card admin-mt">
    <h2 className="admin-card-title">发布重大更新公告</h2>
    <p className="admin-meta">发布后立即通知当前收藏者，并保留历史记录。请说明重要变化、影响和升级建议。</p>
    {published ? <div role="status"><p>公告已发布，收藏者可在消息中心查看。</p><Button variant="outline" onClick={() => {
      setPublished(false); setPreview(false); setInput({ ...input, title: "", body: "", sourceUrl: "" }); attempt.current = null;
    }}>再写一条公告</Button></div> : preview ? <div>
      <p>{plugins.find(plugin => plugin.id === input.pluginId)?.name}</p><h3>{input.title}</h3>
      <Suspense fallback={<p role="status">正在加载预览…</p>}>
        <MarkdownBody body={input.body.trim()} className="update-body" />
        {input.sourceUrl && <p>{input.sourceUrl}</p>}
        <div className="admin-inline-stats admin-mt"><Button disabled={busy} onClick={publish}>发布并提醒收藏者</Button>
          <Button variant="outline" disabled={busy} onClick={() => setPreview(false)}>返回修改</Button></div>
      </Suspense>
    </div> : <form className="announcement-form" onSubmit={submit}>
      <label>插件<select required value={input.pluginId} onChange={event => setInput({ ...input, pluginId: event.target.value })}>
        {plugins.map(plugin => <option key={plugin.id} value={plugin.id}>{plugin.name}</option>)}</select></label>
      <label>公告标题<input required minLength={2} maxLength={200} value={input.title} onChange={event => setInput({ ...input, title: event.target.value })} /></label>
      <AdminMarkdownField
        label="更新说明（支持 Markdown）"
        required
        minLength={10}
        maxLength={8000}
        rows={7}
        value={input.body}
        onChange={body => setInput({ ...input, body })}
        previewClassName="admin-markdown-preview-body"
        headingLevel="h2"
      />
      <label>来源链接（选填，HTTPS）<input type="url" pattern="https://.*" maxLength={2000} value={input.sourceUrl} onChange={event => setInput({ ...input, sourceUrl: event.target.value })} /></label>
      <Button type="submit" disabled={!plugins.length}>预览公告</Button>
    </form>}
    {problem && <p role="alert" className="admin-error">{problem}</p>}
  </section>;
}
