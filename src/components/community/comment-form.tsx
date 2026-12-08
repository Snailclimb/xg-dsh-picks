"use client";

import { useState, type FormEvent } from "react";
import { communityText, validCommunityText, type Experience } from "@/lib/community";
import { Button } from "../ui/button";
import Send from "kubai-icons-react/icons/send";

export type Draft = { body: string; experience: Experience | null };
export const emptyDraft: Draft = { body: "", experience: null };

export function CommentForm({ draft, setDraft, busy, waiting, editing, replying, signIn, submit, cancel }: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  busy: boolean;
  waiting?: boolean;
  editing?: boolean;
  replying?: boolean;
  signIn?: () => void;
  submit: (draft: Draft) => void;
  cancel?: () => void;
}) {
  const [problem, setProblem] = useState("");
  const count = Array.from(communityText(draft.body)).length;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (signIn) {
      signIn();
      return;
    }
    const body = communityText(draft.body);
    if (!validCommunityText(body)) {
      setProblem("请输入 2–2000 个字符，并移除不可显示的控制字符。");
      return;
    }
    setProblem("");
    submit({ ...draft, body });
  }

  return <form className="comment-form" onSubmit={onSubmit}>
    <label>
      {editing ? "编辑评论正文" : replying ? "回复正文" : "评论正文"}
      <textarea autoFocus={replying} value={draft.body} rows={4} maxLength={4000} required disabled={busy}
        onChange={(event) => { setDraft({ ...draft, body: event.target.value }); setProblem(""); }}
        placeholder={editing ? undefined : "分享你的看法或问题"} />
    </label>
    <div className="comment-form-toolbar">
      <span className="comment-count">{count} / 2000</span>
    </div>
    {problem && <p className="community-error" role="alert">{problem}</p>}
    <div className="community-actions">
      <Button type="submit" disabled={busy || (!signIn && !draft.body.trim())} waiting={waiting}>
        <Send size={16} variant="soft" trigger="none" aria-hidden="true" />
        {signIn ? "登录后发表回复" : editing ? "保存修改" : replying ? "发表回复" : "发表评论"}
      </Button>
      {cancel && <Button variant="ghost" disabled={busy} onClick={cancel}>取消</Button>}
    </div>
  </form>;
}
