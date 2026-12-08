"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { feedbackFields, validFeedbackText, feedbackStatuses, reportReasons, reportResults, requestTopics, type FeedbackInput } from "@/lib/feedback";
import { communityText } from "@/lib/community";
import { beijingDate } from "@/lib/metrics";
import { LoginButton } from "./login-dialog";
import { accountMutation, useAccount } from "./session";
import { Button } from "../ui/button";
import { communityRequest, messageFor } from "../community/client";

type History = {
  items: { id: string; input: FeedbackInput; status: keyof typeof feedbackStatuses; note: string | null; createdAt: string }[];
  reports: { commentId: string; pluginId: string; reason: keyof typeof reportReasons; result: keyof typeof reportResults | null; createdAt: string }[];
};

export function SupportRequests() {
  const { session, refresh } = useAccount();
  if (session.status === "loading") return <p role="status">正在读取账户状态…</p>;
  if (session.status === "failed") return <Button variant="outline" onClick={refresh}>重新读取登录状态</Button>;
  const viewer = session.data.viewer;
  if (!viewer) return <>
    {session.data.loginAvailable
      ? <LoginButton destination={() => ({ kind: "support", anchor: "requests" })} loginAvailable>登录后申请或查看记录</LoginButton>
      : <p>登录暂不可用。恢复后可在这里联系维护者。</p>}
    <div id="my-records" className="support-records-anchor" tabIndex={-1}>
      <h3>我的反馈与举报</h3>
      {session.data.loginAvailable ? <>
        <p>登录后可查看你提交过的站点求助、插件反馈与评论举报进度，登录后会自动回到此处。</p>
        <LoginButton variant="outline" destination={() => ({ kind: "support", anchor: "my-records" })} loginAvailable>登录后查看记录</LoginButton>
      </> : <p>登录暂不可用。恢复后可在这里查看你的反馈与举报记录。</p>}
    </div>
  </>;
  return <Requests key={viewer.id} userId={viewer.id} />;
}

function Requests({ userId }: { userId: string }) {
  const retry = useRef<{ detail: string; key: string } | null>(null);
  const { notifyFeedbackChange } = useAccount();
  const [topic, setTopic] = useState<keyof typeof requestTopics>("help");
  const [problem, setProblem] = useState("");
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: ["private", userId, "feedback"], retry: false, refetchOnWindowFocus: "always",
    queryFn: ({ signal }) => communityRequest<History>("/api/feedback", { signal, headers: { "X-Account-Id": userId } }),
  });
  const history = query.data;
  const readProblem = query.error && messageFor(query.error);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const issue = communityText(String(fields.get("issue") ?? ""));
    if (issue.length > feedbackFields.issue.max || !validFeedbackText(issue)) {
      setProblem(`请输入 1–${feedbackFields.issue.max} 个字符，并移除不可显示的控制字符。`);
      return;
    }
    const input = { kind: "support", topic: fields.get("topic"), issue };
    const detail = JSON.stringify(input);
    if (retry.current?.detail !== detail) retry.current = { detail, key: crypto.randomUUID() };
    setBusy(true);
    setProblem("");
    setReceipt("");
    try {
      const { id } = await communityRequest<{ id: string }>("/api/feedback", accountMutation("POST", userId, input, retry.current.key));
      setReceipt("已提交，申请编号：" + id);
      retry.current = null;
      form.reset();
      notifyFeedbackChange(userId);
    } catch (error) { setProblem(messageFor(error)); }
    finally { setBusy(false); }
  }

  return <>
    <form className="comment-form feedback-form" onSubmit={submit}>
      <label>申请类型 <select name="topic" value={topic} onChange={(event) => setTopic(event.target.value as keyof typeof requestTopics)} disabled={busy}>
        {Object.entries(requestTopics).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      {topic === "delete_account" && (
        <p className="support-delete-notice" role="note">
          删除账号需使用要删除的账号本人提交，维护者人工核对后办理。申请提交后请留意本页回复；完成删除后，原账号及这条申请将无法再查。请勿填写密码、令牌或其他凭据。
        </p>
      )}
      <label>说明 <textarea name="issue" rows={4} required maxLength={feedbackFields.issue.max} disabled={busy} /></label>
      <Button type="submit" disabled={busy} waiting={busy}>提交申请</Button>
      {problem && <p role="alert">{problem}</p>}
      {receipt && <p role="status" style={{ overflowWrap: "anywhere" }}>{receipt}</p>}
    </form>
    <h3 id="my-records">我的反馈与举报</h3>
    {readProblem ? <p role="alert">{readProblem} <Button variant="outline" onClick={() => query.refetch()}>重试</Button></p>
      : !history ? <p role="status">正在读取记录…</p>
      : <>
        <p>各显示最近 50 条。处理说明仅当前账号和维护者可见。</p>
        {history.items.length ? <ul>{history.items.map(row => <li key={row.id}>
          <strong>{row.input.kind === "support" ? requestTopics[row.input.topic] : row.input.kind === "submission" ? row.input.repositoryUrl : "插件反馈 · " + row.input.pluginId}</strong>
          {" · "}{feedbackStatuses[row.status]}{" · "}<time dateTime={row.createdAt}>{beijingDate(row.createdAt)}</time>
          <p style={{ overflowWrap: "anywhere" }}>{row.input.kind === "submission" ? row.input.summary : row.input.issue}</p>
          {row.note && <p style={{ overflowWrap: "anywhere" }}>维护者回复：{row.note}</p>}
        </li>)}</ul> : <p>还没有反馈或求助记录。</p>}
        {history.reports.length ? <ul>{history.reports.map(row => <li key={row.commentId}>
          评论举报 · {row.pluginId} · {reportReasons[row.reason]} · {row.result ? reportResults[row.result] : "待处理"}
          {" · "}<time dateTime={row.createdAt}>{beijingDate(row.createdAt)}</time>
        </li>)}</ul> : <p>还没有举报记录。</p>}
      </>}
  </>;
}
