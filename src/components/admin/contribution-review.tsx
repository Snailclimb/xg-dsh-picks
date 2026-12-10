"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { contributionKinds, contributionLabels, type ContributionKind } from "@/lib/contributions";
import { AdminApiError, adminApi, errorText } from "./api";
import { useFeedbackToast } from "../ui/feedback-toast";
import { AdminQuickPhrases } from "./primitives";
import { Button } from "../ui/button";

const errors: Record<string, string> = {
  VALIDATION_FAILED: "请检查处理结果和说明。说明需要包含正文。",
  FEEDBACK_ALREADY_HANDLED: "反馈已在别处处理，请刷新后核对结果。",
  SUBMISSION_NOT_PUBLISHED: "当前公开目录中没有匹配的收录条目。",
  CONTRIBUTION_PLUGIN_MISMATCH: "采纳记录须关联该反馈对应的已收录插件。",
  CONTRIBUTION_DUPLICATE: "这项贡献已有采纳记录。",
  SENIOR_CONTRIBUTION_REQUIRED: "请先确认账号正常，并已有采纳记录。",
  SENIOR_ALREADY_REVIEWED: "等级已在别处更新，请刷新后核对。",
  NICKNAME_REVIEW_CONFLICT: "这份昵称申请已处理或已被替换，请核对最新申请。",
  COMMENT_REVIEW_CONFLICT: "评论版本或审核状态已变化，请刷新后核对。",
};

function usePhraseInput() {
  const ref = useRef<HTMLTextAreaElement>(null);
  function insert(phrase: string) {
    const input = ref.current;
    if (!input) return;
    const space = input.maxLength - input.value.length + input.selectionEnd - input.selectionStart;
    input.focus();
    if (space >= phrase.length) input.setRangeText(phrase, input.selectionStart, input.selectionEnd, "end");
  }
  return { ref, insert };
}

function useReview(path: string) {
  const toast = useFeedbackToast();
  const client = useQueryClient();
  const router = useRouter();
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState(false);

  async function save(input: Record<string, string | number>) {
    if (busy || saved) return;
    const card = document.activeElement?.closest<HTMLElement>(".admin-review");
    function focusAfterReview() {
      if (!card || (document.activeElement !== document.body && !card.contains(document.activeElement))) return;
      const target = card.nextElementSibling?.closest<HTMLElement>(".admin-review") ??
        card.previousElementSibling?.closest<HTMLElement>(".admin-review") ?? document.getElementById("admin-main");
      target?.focus();
    }
    const body = JSON.stringify(input);
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    setProblem("");
    setBusy(true);
    try {
      await adminApi("POST", path, input, attempt.current.key);
      focusAfterReview();
      setSaved(true);
      if (path.startsWith("/admin/api/feedback/")) await client.invalidateQueries({ queryKey: ["feedback-queue"] });
      if (path.startsWith("/admin/api/reports/")) await client.invalidateQueries({ queryKey: ["moderation", "queue"] });
      router.refresh();
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 409) {
        focusAfterReview();
        router.refresh();
        toast(errors[error.code] ?? "记录已在别处更新，请核对最新状态。");
        if (path.startsWith("/admin/api/reports/")) await client.invalidateQueries({ queryKey: ["moderation", "queue"] });
        if (path.startsWith("/admin/api/feedback/")) {
          await client.invalidateQueries({ queryKey: ["feedback-queue"] });
        }
      }
      setProblem(error instanceof AdminApiError ? errors[error.code] ?? errorText(error) : errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return { save, busy, saved, problem };
}

export function FeedbackReview({ id, source, pending, plugins }: {
  id: string;
  source: "submission" | "correction" | "support";
  pending: boolean;
  plugins: { id: string; name: string }[];
}) {
  const { save, busy, saved, problem } = useReview("/admin/api/feedback/" + id);
  const [action, setAction] = useState(pending ? "" : "accept");
  const [kind, setKind] = useState<ContributionKind>(source === "submission" ? "submission" : "correction");
  const { ref: reasonRef, insert } = usePhraseInput();
  const canAccept = source !== "support" && plugins.length > 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reason = String(form.get("reason") ?? "");
    void save(action === "accept" ? { action, reason, kind, pluginId: String(form.get("pluginId") ?? "") } : { action, reason });
  }

  return <section className="admin-card admin-feedback-panel" aria-labelledby="feedback-review">
    <h2 className="admin-card-title" id="feedback-review">{pending ? "处理反馈" : "确认历史采纳"}</h2>
    <p className="admin-note">{pending
      ? "首次处理的说明或采纳依据会作为公开回复展示给提交人，请勿填写内部信息。"
      : "本次只追加贡献记录，不会改写原公开回复、处理时间或处理人。"}</p>
    {!canAccept && source !== "support" && <p className="admin-meta">公开目录中暂无匹配的插件。插件上线后，可在这里确认采纳。</p>}
    {!pending && !canAccept ? null : <form className="admin-form admin-mt" onSubmit={submit}>
      <label className="admin-field">处理结果
        <select value={action} onChange={event => setAction(event.target.value)} required disabled={busy || saved}>
          {pending && <option value="" disabled>选择处理结果</option>}
          {canAccept && <option value="accept">采纳并记入贡献</option>}
          {pending && <><option value="resolve">标为已处理</option><option value="reject">拒绝</option></>}
        </select>
      </label>
      {action === "accept" && <>
        <label className="admin-field">关联插件
          <select name="pluginId" required disabled={busy || saved} defaultValue={plugins.length === 1 ? plugins[0].id : ""}>
            {plugins.length > 1 && <option value="" disabled>选择已收录插件</option>}
            {plugins.map(plugin => <option key={plugin.id} value={plugin.id}>{plugin.name}</option>)}
          </select>
        </label>
        <label className="admin-field">贡献类别
          <select value={kind} onChange={event => setKind(event.target.value as ContributionKind)} disabled={busy || saved}>
            {contributionKinds.filter(value => (value === "submission") === (source === "submission"))
              .map(value => <option key={value} value={value}>{contributionLabels[value]}</option>)}
          </select>
        </label>
      </>}
      {action && action !== "accept" && <AdminQuickPhrases disabled={busy || saved} onPick={insert}
        phrases={action === "resolve" ? ["已核对并处理。", "已更新相关资料。"] : ["暂时无法复现。", "请补充核验资料。"]} />}
      <label className="admin-field">{action === "accept" ? "采纳依据" : "处理说明（提交人可见）"}
        {action === "accept" && <span className="admin-meta">{source === "submission"
          ? "填写可核验的记录，说明这条投稿如何促成该插件的首次收录。"
          : "填写可核验的编辑或问题复现记录。使用经验应包含版本、环境、步骤及编辑采纳记录。"}</span>}
        <textarea ref={reasonRef} name="reason" required maxLength={2000} rows={5} disabled={busy || saved} />
      </label>
      {problem && <p className="admin-form-error" role="alert">{problem}</p>}
      {saved && <p className="admin-form-ok" role="status">已保存处理结果。</p>}
      <div><Button type="submit" disabled={busy || saved} waiting={busy}>保存处理结果</Button></div>
    </form>}
  </section>;
}

export function SeniorContributionReview({ id, confirmed, canConfirm }: { id: string; confirmed: boolean; canConfirm: boolean }) {
  const { save, busy, saved, problem } = useReview("/admin/api/site-users/" + id + "/contribution");
  if (!confirmed && !canConfirm) return null;
  return <form className="admin-form admin-mt" onSubmit={event => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
    void save({ action: confirmed ? "revoke" : "confirm", reason });
  }}>
    <label className="admin-field">{confirmed ? "撤销理由" : "资深贡献者确认依据"}
      {!confirmed && <span className="admin-meta">核对已采纳记录，说明哪些贡献体现了持续的质量。</span>}
      <textarea name="reason" required maxLength={2000} rows={3} disabled={busy || saved} />
    </label>
    {problem && <p className="admin-form-error" role="alert">{problem}</p>}
    {saved && <p className="admin-form-ok" role="status">已更新贡献等级。</p>}
    <div><Button type="submit" variant="outline" disabled={busy || saved} waiting={busy}>
      {confirmed ? "撤销资深贡献者确认" : "确认为资深贡献者"}
    </Button></div>
  </form>;
}

export function PendingReviewActions({ id, revision }: { id: string; revision?: number }) {
  const nickname = revision === undefined;
  const { save, busy, saved, problem } = useReview((nickname ? "/admin/api/nicknames/" : "/admin/api/reports/") + id);
  function decide(action: "approve" | "reject") {
    return save(revision === undefined ? { action } : { action, revision });
  }
  return <div aria-busy={busy}>
    {saved ? <p className="admin-meta" role="status">已处理</p> : <div className="admin-inline-stats">
      <Button type="button" disabled={busy} onClick={() => void decide("approve")}>通过并发布</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => void decide("reject")}>拒绝</Button>
    </div>}
    {problem && <p className="admin-form-error" role="alert">{problem}</p>}
  </div>;
}

export function ReportReview({ id, hidden, pending, groupVersion, canHide }: {
  id: string; hidden: boolean; pending: boolean; groupVersion: string; canHide: boolean;
}) {
  const { save, busy, saved, problem } = useReview("/admin/api/reports/" + id);
  const { ref: reasonRef, insert } = usePhraseInput();
  return <form className="admin-form admin-mt" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void save({ groupVersion, action: String(fields.get("action") ?? ""), reason: String(fields.get("reason") ?? "") });
  }}>
    <label className="admin-field">处理结果
      <select name="action" defaultValue="" required disabled={busy || saved}>
        <option value="" disabled>选择处理结果</option>
        {pending && <>{canHide && <option value="hide">隐藏评论并处理举报</option>}<option value="dismiss">驳回举报，保留现状</option></>}
        {hidden && <option value="restore">恢复评论</option>}
      </select>
    </label>
    {hidden && pending && <p className="admin-meta">恢复只改变评论的可见性，待处理回执仍需单独处理。</p>}
    <AdminQuickPhrases phrases={["广告引流", "人身攻击", "正常讨论", "证据不足"]} disabled={busy || saved} onPick={insert} />
    <label className="admin-field">审核依据（仅后台可见）
      <textarea ref={reasonRef} name="reason" rows={3} required maxLength={500} disabled={busy || saved} />
    </label>
    {problem && <p className="admin-form-error" role="alert">{problem}</p>}
    {saved && <p className="admin-form-ok" role="status">已记录处理结果。</p>}
    <div><Button type="submit" disabled={busy || saved} waiting={busy}>保存处理结果</Button></div>
  </form>;
}
