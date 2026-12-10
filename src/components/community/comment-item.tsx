"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import Reply from "kubai-icons-react/icons/reply";
import Pencil from "kubai-icons-react/icons/pencil";
import Trash from "kubai-icons-react/icons/trash";
import Flag from "kubai-icons-react/icons/flag";
import { reportLabels, type Comment, type ReportReason } from "@/lib/community";
import { Button } from "../ui/button";
import { Avatar } from "./avatar";
import { CommentForm } from "./comment-form";
import { CommentMarkdown } from "./comment-markdown";
import { EngagementControl } from "./engagement";
import { ContributionBadge } from "./contribution-badge";

const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });

export function CommentItem({ comment, rechecking, own, signedIn, busy, waiting, problem, onEdit, onDelete, onReport, onLogin, onRefresh, onReply }: {
  comment: Comment;
  rechecking: boolean;
  own: boolean;
  signedIn: boolean;
  busy: boolean;
  waiting?: string;
  problem?: string;
  onEdit: (body: string, experience: Comment["experience"], revision: number) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
  onReport: (reason: ReportReason) => Promise<boolean>;
  onLogin?: () => void;
  onReply?: () => void;
  onRefresh: () => void;
}) {
  const [mode, setMode] = useState<"edit" | "delete" | "report">();
  const [draft, setDraft] = useState({ body: comment.body, experience: comment.experience, revision: comment.revision });
  const [reason, setReason] = useState<ReportReason>("spam");
  const [reported, setReported] = useState(false);

  async function submitReport(event: FormEvent) {
    event.preventDefault();
    if (await onReport(reason)) {
      setReported(true);
      setMode(undefined);
    }
  }

  return <article id={"comment-" + comment.id} tabIndex={-1} className="comment-item" style={rechecking ? { visibility: "hidden" } : undefined}>
    <header className="comment-header">
      {comment.author.profileHref ? (
        <Link href={comment.author.profileHref} prefetch={false} className="comment-author-avatar" aria-label={`查看 ${comment.author.name} 的公开主页`}>
          <Avatar {...comment.author} />
        </Link>
      ) : (
        <Avatar {...comment.author} />
      )}
      <div>
        <p className="contribution-identity">
          {comment.author.profileHref ? (
            <Link href={comment.author.profileHref} prefetch={false} className="comment-author-link">
              <strong>{comment.author.name}</strong>
            </Link>
          ) : (
            <strong>{comment.author.name}</strong>
          )}
          <ContributionBadge level={comment.author.contributionLevel ?? 1} />
        </p>
        <p className="comment-date"><time dateTime={comment.createdAt}>{time.format(new Date(comment.createdAt))}</time>{comment.revision > 1 && comment.updatedAt !== comment.createdAt && "　已更新"}</p>
      </div>
    </header>
    {comment.replyTo && <p className="comment-reply-to">回复 {comment.replyTo.name ?? "原评论"}</p>}
    {mode === "edit" && own ? <>
      <CommentForm draft={draft} setDraft={(value) => setDraft({ ...value, revision: draft.revision })} busy={busy} waiting={waiting === "edit"} editing
        submit={async (value) => { if (await onEdit(value.body, value.experience, draft.revision)) setMode(undefined); }}
        cancel={() => setMode(undefined)} />
      {draft.revision !== comment.revision && <Button variant="link" onClick={() => {
        setDraft({ body: comment.body, experience: comment.experience, revision: comment.revision });
      }}>读取当前版本</Button>}
    </> : <CommentMarkdown text={comment.body} className="comment-body" />}
    {mode === undefined && <div className="comment-interactions">
      <EngagementControl id={comment.id} kind="comment" onLogin={onLogin} />
      {onReply && <Button variant="link" className="comment-reply-action" disabled={busy} onClick={onReply}><Reply size={16} variant="soft" trigger="none" aria-hidden="true" />回复</Button>}
      {own && <div className="community-actions comment-controls">
        <Button variant="link" onClick={() => {
          setDraft({ body: comment.body, experience: comment.experience, revision: comment.revision });
          setMode("edit");
        }}><Pencil size={14} variant="soft" trigger="none" aria-hidden="true" />编辑</Button>
        <Button variant="link" onClick={() => setMode("delete")}><Trash size={14} variant="soft" trigger="none" aria-hidden="true" />删除</Button>
      </div>}
      {!own && (signedIn || onLogin) && <Button className="comment-report" variant="link" disabled={reported} onClick={() => signedIn ? setMode("report") : onLogin?.()}>
        <Flag size={14} variant="soft" trigger="none" aria-hidden="true" />{reported ? "已举报" : signedIn ? "举报" : "登录后举报"}
      </Button>}
    </div>}
    {own && mode === "edit" && <Button className="comment-refresh" variant="link" disabled={busy} waiting={waiting === "refresh"} onClick={onRefresh}>刷新评论</Button>}
    {own && mode === "delete" && <div className="comment-confirm">
      <p>删除后，评论正文将从讨论区移除。</p>
      <div className="community-actions">
        <Button variant="outline" disabled={busy} waiting={waiting === "delete"} onClick={onDelete}>确认删除</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setMode(undefined)}>取消</Button>
      </div>
    </div>}
    {!own && mode === "report" && signedIn && <form className="comment-confirm" onSubmit={submitReport}>
      <label className="experience-select">举报原因
        <select value={reason} onChange={(event) => setReason(event.target.value as ReportReason)} disabled={busy}>
          {Object.entries(reportLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <div className="community-actions">
        <Button type="submit" variant="outline" disabled={busy} waiting={waiting === "report"}>提交举报</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setMode(undefined)}>取消</Button>
      </div>
    </form>}
    {problem && <p className="inline-problem" role="alert">{problem}</p>}
  </article>;
}
