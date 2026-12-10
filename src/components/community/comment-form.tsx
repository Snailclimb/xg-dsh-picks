"use client";

import { useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { communityText, validCommunityText, type Experience } from "@/lib/community";
import { Button } from "../ui/button";
import { CommentMarkdown } from "./comment-markdown";
import Bold from "kubai-icons-react/icons/bold";
import Italic from "kubai-icons-react/icons/italic";
import Code from "kubai-icons-react/icons/code";
import FileCode from "kubai-icons-react/icons/file-code";
import Link2 from "kubai-icons-react/icons/link-2";
import Eye from "kubai-icons-react/icons/eye";
import Pencil from "kubai-icons-react/icons/pencil";
import Send from "kubai-icons-react/icons/send";

const subscribeShortcut = () => () => {};
const getClientShortcut = () =>
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? "⌘+Enter" : "Ctrl+Enter";
const getServerShortcut = () => "Ctrl+Enter";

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
  const inputId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [problem, setProblem] = useState("");
  const [preview, setPreview] = useState(false);
  const shortcut = useSyncExternalStore(subscribeShortcut, getClientShortcut, getServerShortcut);
  const normalized = communityText(draft.body);
  const count = Array.from(normalized).length;

  function applyFormat(before: string, after: string, placeholder: string) {
    setPreview(false);
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draft.body.length;
    const end = el?.selectionEnd ?? draft.body.length;
    const selected = draft.body.slice(start, end) || placeholder;
    const next = draft.body.slice(0, start) + before + selected + after + draft.body.slice(end);
    setDraft({ ...draft, body: next });
    setProblem("");
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  }

  function submitDraft() {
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
    setPreview(false);
    submit({ ...draft, body });
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    submitDraft();
  }

  const labelText = editing ? "编辑评论正文" : replying ? "回复正文" : "评论正文";

  return <form className="comment-form" onSubmit={onSubmit}>
    <div className="comment-composer">
      <div className="comment-toolbar">
        <div className="comment-tools" role="toolbar" aria-label="Markdown 格式工具">
          <button type="button" title="粗体" aria-label="粗体" disabled={busy}
            onClick={() => applyFormat("**", "**", "粗体文字")}>
            <Bold size={15} variant="soft" trigger="none" aria-hidden="true" />
          </button>
          <button type="button" title="斜体" aria-label="斜体" disabled={busy}
            onClick={() => applyFormat("*", "*", "斜体文字")}>
            <Italic size={15} variant="soft" trigger="none" aria-hidden="true" />
          </button>
          <button type="button" title="行内代码" aria-label="行内代码" disabled={busy}
            onClick={() => applyFormat("`", "`", "code")}>
            <Code size={15} variant="soft" trigger="none" aria-hidden="true" />
          </button>
          <button type="button" title="代码块" aria-label="代码块" disabled={busy}
            onClick={() => applyFormat("\n```\n", "\n```\n", "代码片段")}>
            <FileCode size={15} variant="soft" trigger="none" aria-hidden="true" />
          </button>
          <button type="button" title="插入链接" aria-label="插入链接" disabled={busy}
            onClick={() => applyFormat("[", "](https://)", "链接文字")}>
            <Link2 size={15} variant="soft" trigger="none" aria-hidden="true" />
          </button>
        </div>
        <div className="comment-toolbar-right">
          <span className="comment-md-tag">Markdown</span>
          <div className="comment-mode-tabs" role="group" aria-label="评论模式切换">
            <button
              type="button"
              className="comment-mode-tab"
              aria-pressed={!preview}
              disabled={busy}
              onClick={() => setPreview(false)}
            >
              <Pencil size={13} variant="soft" trigger="none" aria-hidden="true" />
              编辑
            </button>
            <button
              type="button"
              className="comment-mode-tab"
              aria-pressed={preview}
              disabled={busy}
              onClick={() => setPreview(true)}
            >
              <Eye size={13} variant="soft" trigger="none" aria-hidden="true" />
              预览
            </button>
          </div>
        </div>
      </div>

      <label htmlFor={inputId} className="sr-only">{labelText}</label>
      <textarea
        ref={textareaRef}
        id={inputId}
        autoFocus={replying}
        value={draft.body}
        rows={4}
        maxLength={4000}
        required
        disabled={busy}
        hidden={preview}
        onInvalid={() => {
          if (preview) flushSync(() => setPreview(false));
        }}
        aria-describedby={inputId + "-limit"}
        onChange={(event) => { setDraft({ ...draft, body: event.target.value }); setProblem(""); }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            submitDraft();
          }
        }}
        placeholder={editing ? undefined : "分享你的看法或问题（支持 Markdown）"}
      />
      {preview && (
        <div className="comment-preview" aria-label="评论预览">
          {count > 2000 ? (
            <p className="comment-preview-empty">请将评论缩短至 2000 字以内后预览。</p>
          ) : count > 0 ? (
            <CommentMarkdown text={normalized} />
          ) : (
            <p className="comment-preview-empty">暂无内容可预览</p>
          )}
        </div>
      )}

      <div className="comment-composer-foot">
        <span id={inputId + "-limit"} className="comment-foot-meta">
          <span>{shortcut} 发表</span>
          <span className="comment-count">{count} / 2000</span>
        </span>
      </div>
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
