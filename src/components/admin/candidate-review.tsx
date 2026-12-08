"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { shanghaiDay } from "@/lib/collection-date";
import { AdminApiError, adminApi, errorText, lines } from "./api";

type Candidate = {
  candidateId: string;
  identity: { repositoryUrl: string | null; repoId: number | null; subpath: string };
  npmPackages: string[];
  pluginId: string | null;
  status: string;
  version: number;
};

type Decision = "approved" | "needs-info" | "rejected" | "pending";

const actionLabels: Record<Decision, string> = {
  approved: "通过审核",
  "needs-info": "退回补充",
  rejected: "拒绝",
  pending: "重新审核",
};

function suggestedPluginId(candidate: Candidate) {
  return candidate.pluginId ?? candidate.candidateId.replace(/^candidate-/, "").slice(0, 60);
}

export function CandidateReviewForm({ candidate, canReopen }: { candidate: Candidate; canReopen: boolean }) {
  const router = useRouter();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [reason, setReason] = useState("");
  const [pluginId, setPluginId] = useState(() => suggestedPluginId(candidate));
  const [repoId, setRepoId] = useState(candidate.identity.repoId === null ? "" : String(candidate.identity.repoId));
  const [files, setFiles] = useState("README.md\npackage.json");
  const [npmState, setNpmState] = useState("unknown");
  const [npmName, setNpmName] = useState(candidate.npmPackages[0] ?? "");
  const [npmNote, setNpmNote] = useState("");
  const [checkedAt, setCheckedAt] = useState(() => shanghaiDay(new Date().toISOString()));
  const [continueDraft, setContinueDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const done = candidate.status === "rejected" || candidate.status === "approved";
  const canApprove = !done && candidate.identity.repositoryUrl !== null;
  const approving = decision === "approved";
  const needsReason = decision !== "rejected";

  function choose(next: Decision) {
    setDecision(next);
    setReason("");
    setMessage(null);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !decision || (needsReason && !reason.trim()) || (approving && !canApprove)) return;
    setBusy(true);
    setMessage(null);
    try {
      const body: Record<string, unknown> = { version: candidate.version, decision, reason: needsReason ? reason : "" };
      if (done && decision === "pending") body.reopen = true;
      if (approving) {
        body.pluginId = pluginId.trim();
        body.continueDraft = continueDraft;
        body.mapping = {
          repositoryUrl: candidate.identity.repositoryUrl,
          repoId: Number(repoId),
          subpath: candidate.identity.subpath,
          files: lines(files),
          npm: {
            state: npmState,
            name: npmState === "confirmed" ? npmName.trim() : null,
            note: npmNote.trim() || "npm 包名待核对。",
            checkedAt,
          },
        };
      }
      const result = await adminApi<{ pluginId: string | null; draft: { id: string } | null }>(
        "POST", "/admin/api/candidates/" + encodeURIComponent(candidate.candidateId) + "/reviews", body, true,
      );
      if (approving && result.pluginId && result.draft) {
        router.push("/admin/plugins/" + encodeURIComponent(result.pluginId));
        return;
      }
      setDecision(null);
      setMessage({ kind: "ok", text: "审核结果已保存。" });
      router.refresh();
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof AdminApiError && error.code === "ACTIVE_DRAFT"
        ? "这个插件已有草稿。请到「来源设置」核对插件 ID，再选择是否沿用草稿。"
        : errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="admin-form" onSubmit={submit}>
      {!decision && (
        <div className="admin-row-actions">
          {canApprove && <Button onClick={() => choose("approved")}>通过审核</Button>}
          {candidate.status === "pending" && <Button variant="outline" onClick={() => choose("needs-info")}>退回补充</Button>}
          {!done && <Button variant="outline" onClick={() => choose("rejected")}>拒绝</Button>}
          {candidate.status === "needs-info" && <Button variant="outline" onClick={() => choose("pending")}>资料已补齐</Button>}
          {done && canReopen && <Button variant="outline" onClick={() => choose("pending")}>重新审核</Button>}
        </div>
      )}
      {!done && !candidate.identity.repositoryUrl && <p className="admin-meta">通过审核需要核实 GitHub 仓库。</p>}
      {decision && <>
        <h3>{decision === "pending" && !done ? "资料已补齐" : actionLabels[decision]}</h3>
        {done && <p className="admin-meta">重新审核会把候选退回待审，关联的未发布草稿可能被撤销。</p>}
        {approving && <p className="admin-meta">通过后进入插件编辑。请按实际安装单元审核，统一安装的套件只收录一个主条目。仓库至少需要 50 Star 才能发布。</p>}
        {approving && candidate.identity.repoId === null && (
          <label className="admin-field">数值仓库 ID<Input value={repoId} required pattern="[1-9][0-9]*" inputMode="numeric" onChange={(event) => setRepoId(event.currentTarget.value)} /></label>
        )}
        {needsReason && (
          <label className="admin-field">
            {approving ? "审核依据" : "原因"}
            <textarea value={reason} required maxLength={1000} rows={3} onChange={(event) => setReason(event.currentTarget.value)} />
          </label>
        )}
        {approving && (
          <details className="admin-editor-more">
            <summary>来源设置</summary>
            <div className="admin-form-grid">
              <label className="admin-field">插件 ID<Input value={pluginId} onChange={(event) => setPluginId(event.currentTarget.value)} /></label>
              <label className="admin-field">跟踪文件（每行一个）<textarea rows={3} value={files} onChange={(event) => setFiles(event.currentTarget.value)} /></label>
              <label className="admin-field">npm 包
                <select value={npmState} onChange={(event) => setNpmState(event.currentTarget.value)}>
                  <option value="unknown">待核对</option>
                  <option value="confirmed">已确认包名</option>
                  <option value="none">确认无 npm 包</option>
                </select>
              </label>
              {npmState === "confirmed" && <label className="admin-field">npm 包名<Input value={npmName} onChange={(event) => setNpmName(event.currentTarget.value)} /></label>}
              <label className="admin-field">npm 核对依据<textarea rows={2} value={npmNote} onChange={(event) => setNpmNote(event.currentTarget.value)} /></label>
              <label className="admin-field">核对日期<Input type="date" value={checkedAt} onChange={(event) => setCheckedAt(event.currentTarget.value)} /></label>
              <label className="admin-field"><span><input type="checkbox" checked={continueDraft} onChange={(event) => setContinueDraft(event.currentTarget.checked)} /> 关联已有草稿并继续编辑</span></label>
            </div>
          </details>
        )}
        <div className="admin-row-actions">
          <Button type="submit" waiting={busy} disabled={busy || (needsReason && !reason.trim()) || (approving && npmState !== "unknown" && !npmNote.trim())}>{approving ? "通过并编辑插件" : "确认"}</Button>
          <Button variant="outline" disabled={busy} onClick={() => { setDecision(null); setMessage(null); }}>取消</Button>
        </div>
      </>}
      {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
    </form>
  );
}
