"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminApi, errorText } from "./api";

export function CandidateCreateForm() {
  const router = useRouter();
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [repoId, setRepoId] = useState("");
  const [subpath, setSubpath] = useState("");
  const [npmPackage, setNpmPackage] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (repoId && !/^\d+$/.test(repoId)) {
      setMessage({ kind: "error", text: "仓库 ID 必须是数字。" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await adminApi<{ candidateId: string; duplicate: boolean }>("POST", "/admin/api/candidates", {
        identity: { repositoryUrl: repositoryUrl || null, repoId: repoId ? Number(repoId) : null, subpath },
        npmPackages: npmPackage ? [npmPackage] : [],
        summary,
      }, true);
      setMessage({
        kind: "ok",
        text: result.duplicate ? "已有同身份候选 " + result.candidateId + "，已补来源。" : "已录入候选 " + result.candidateId + "。",
      });
      setSummary("");
      router.refresh();
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="admin-form" onSubmit={submit}>
      <div className="admin-form-grid">
        <label className="admin-field">仓库 URL<Input value={repositoryUrl} placeholder="https://github.com/owner/repo" onChange={(event) => setRepositoryUrl(event.currentTarget.value)} /></label>
        <label className="admin-field">数值仓库 ID（可后补）<Input value={repoId} inputMode="numeric" onChange={(event) => setRepoId(event.currentTarget.value)} /></label>
        <label className="admin-field">子路径<Input value={subpath} placeholder="留空为仓库根目录" onChange={(event) => setSubpath(event.currentTarget.value)} /></label>
        <label className="admin-field">npm 包名<Input value={npmPackage} onChange={(event) => setNpmPackage(event.currentTarget.value)} /></label>
        <label className="admin-field admin-field-wide">摘要<textarea rows={2} value={summary} maxLength={3000} onChange={(event) => setSummary(event.currentTarget.value)} /></label>
      </div>
      {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
      <Button type="submit" waiting={busy} disabled={!repositoryUrl && !npmPackage}>录入候选</Button>
    </form>
  );
}
