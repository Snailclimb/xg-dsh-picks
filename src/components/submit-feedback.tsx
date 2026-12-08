"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Lock from "kubai-icons-react/icons/lock";
import Send from "kubai-icons-react/icons/send";
import type { Plugin } from "@/data/catalog-types";

type FeedbackPlugin = Pick<Plugin, "id" | "name" | "sourceDocUrl" | "repositoryUrl">;
import { feedbackFields, feedbackHref, type FeedbackField } from "@/lib/feedback";
import { loginFailureText } from "@/lib/community";
import { pluginHref } from "@/lib/plugin-links";
import { accountMutation, useAccount } from "./account/session";
import { LoginButton } from "./account/login-dialog";
import { messageFor, RequestError } from "./community/client";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Suspense, type ReactNode } from "react";

type Fields = Partial<Record<FeedbackField, string>>;
type Draft = { fields: Fields; pending?: { key: string; body: string } };
const proposalFields: FeedbackField[] = ["repositoryUrl", "summary"];
const correctionFields: FeedbackField[] = ["issue", "evidence"];
const prefix = "dsh-picks:feedback-draft:";
const attemptKey = "dsh-picks:feedback-login";

function matchesAttempt(resume: string, scope: string) {
  return sessionStorage.getItem(attemptKey) === resume + ":" + scope;
}

function readDraft(key: string): Draft {
  try {
    const value: Draft | null = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (value?.fields && typeof value.fields === "object") {
      const fields: Fields = {};
      for (const name of Object.keys(feedbackFields) as FeedbackField[]) {
        const field = value.fields[name];
        if (typeof field === "string") fields[name] = field.slice(0, feedbackFields[name].max);
      }
      const pending = value.pending;
      return { fields, ...(typeof pending?.key === "string" && typeof pending.body === "string" ? { pending } : {}) };
    }
  } catch {
    // The form remains usable when storage is unavailable.
  }
  return { fields: {} };
}

function saveDraft(key: string, value: Draft) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Keep the draft in the active form.
  }
}

export function FeedbackDialog({ plugin, children }: { plugin?: FeedbackPlugin; children: ReactNode }) {
  return <Suspense fallback={children}><FeedbackDialogContent plugin={plugin}>{children}</FeedbackDialogContent></Suspense>;
}

function FeedbackDialogContent({ plugin, children }: { plugin?: FeedbackPlugin; children: ReactNode }) {
  const query = useSearchParams();
  const pluginId = plugin?.id;
  const [open, setOpen] = useState(() => query.get("feedback") === (pluginId ? "correction" : "submission"));
  const [loginOpen, setLoginOpen] = useState(false);
  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next && query.has("feedback")) {
      const url = new URL(window.location.href);
      for (const key of ["feedback", "resume", "login", "error"]) url.searchParams.delete(key);
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }
  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>{children}</DialogTrigger>
    <DialogContent className="feedback-dialog" onEscapeKeyDown={(event) => {
      if (loginOpen) { event.preventDefault(); setLoginOpen(false); }
    }}>
      <DialogTitle>{pluginId ? "资料纠错与使用反馈" : "提交插件"}</DialogTitle>
      <DialogDescription className="sr-only">{pluginId ? "提交插件资料纠错" : "推荐 GitHub 插件仓库"}</DialogDescription>
      <SubmitFeedback plugin={plugin} modal loginOpen={loginOpen} onLoginOpenChange={setLoginOpen} />
    </DialogContent>
  </Dialog>;
}

export function SubmitFeedback({ plugin, modal = false, loginOpen, onLoginOpenChange }: { plugin?: FeedbackPlugin; modal?: boolean; loginOpen?: boolean; onLoginOpenChange?: (open: boolean) => void } = {}) {
  const query = useSearchParams();
  const { session, refresh } = useAccount();
  const correction = modal ? Boolean(plugin) : query.get("type") === "correction";
  if (correction && !plugin) return <>
    <h1>资料纠错</h1><p>找不到要纠错的插件。</p><Link href={feedbackHref()}>提交插件</Link>
  </>;
  const resume = query.get("resume");
  const validResume = resume && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(resume) ? resume : null;
  function loginDestination() {
    const scope = plugin ? "correction:" + plugin.id : "submission";
    let resume = validResume;
    try {
      if (Object.keys(readDraft(prefix + "anonymous:" + scope).fields).length && (!resume || !matchesAttempt(resume, scope))) {
        const attempt = crypto.randomUUID();
        sessionStorage.setItem(attemptKey, attempt + ":" + scope);
        resume = attempt;
      }
    } catch {
      // The login still works when storage is unavailable.
    }
    return { kind: "feedback" as const, ...(plugin ? { pluginId: plugin.id } : {}), ...(resume ? { resume } : {}), ...(modal ? { modal: true, directory: window.location.search.slice(0, 1200) } : {}) };
  }
  const heading = plugin ? "资料纠错与使用反馈" : "提交插件";
  const account = session.status === "ready" ? session.data : null;
  return <>
    {!modal && <h1>{heading}</h1>}
    {plugin && <div className="feedback-source">
      <Link href={pluginHref(plugin.id)}>{plugin.name}</Link>
      <a href={plugin.sourceDocUrl ?? plugin.repositoryUrl} target="_blank" rel="noopener noreferrer">查看资料来源</a>
    </div>}
    {account ? account.viewer ? <FeedbackForm key={account.viewer.id + ":" + (plugin?.id ?? "submission")}
      pluginId={plugin?.id} accountId={account.viewer.id}
      resume={validResume} modal={modal} loginFailed={query.get("login") === "failed"} loginError={query.get("error")} refresh={refresh} />
      : <div className="empty-state login-gate">
        <Lock size={40} variant="soft" trigger="none" />
        <h3>{plugin ? "登录后提交插件反馈" : "登录后提交插件"}</h3>
        <p>{plugin
          ? "填写问题说明或参考依据即可提交，进度可在「帮助与隐私」页查看。"
          : "准备 GitHub 仓库链接即可，推荐理由选填。提交后可在「帮助与隐私」页查看审核进度。"}</p>
        {query.get("login") === "failed" && <p className="inline-problem" role="alert">{loginFailureText(query.get("error"), "登录未完成，请重试。")}</p>}
        <LoginButton destination={loginDestination} loginAvailable={account.loginAvailable} dialogOpen={loginOpen} onDialogOpenChange={onLoginOpenChange}>登录</LoginButton>
      </div>
      : session.status === "failed" ? <Button variant="outline" onClick={refresh}>重试登录状态</Button>
        : <p role="status">正在读取登录状态…</p>}
  </>;
}

function FeedbackForm({ pluginId, accountId, resume, modal, loginFailed, loginError, refresh }: {
  pluginId?: string; accountId: string; resume: string | null; modal: boolean; loginFailed: boolean; loginError?: string | null; refresh: () => Promise<void>;
}) {
  const { notifyFeedbackChange } = useAccount();
  const scope = pluginId ? "correction:" + pluginId : "submission";
  const key = prefix + accountId + ":" + scope;
  const [draft, setDraft] = useState(() => {
    const own = readDraft(key);
    if (!resume || loginFailed || own.pending || Object.keys(own.fields).length) return own;
    try {
      if (matchesAttempt(resume, scope)) {
        const anonymous = readDraft(prefix + "anonymous:" + scope);
        if (Object.keys(anonymous.fields).length) return { fields: anonymous.fields };
      }
    } catch {
      // The viewer's own draft stays available.
    }
    return own;
  });
  const [problem, setProblem] = useState(loginFailed ? loginFailureText(loginError) : "");
  const [badField, setBadField] = useState<FeedbackField>();
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const working = useRef(false);
  const result = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!resume && !loginFailed) return;
    try {
      if (resume && matchesAttempt(resume, scope)) {
        if (!loginFailed && !readDraft(key).pending && !Object.keys(readDraft(key).fields).length) {
          sessionStorage.setItem(key, JSON.stringify(draft));
          sessionStorage.removeItem(prefix + "anonymous:" + scope);
        }
        sessionStorage.removeItem(attemptKey);
      }
    } catch {
      // Ignore storage access failures.
    }
    if (!modal) window.history.replaceState(null, "", feedbackHref(pluginId));
  }, [accountId, draft, key, loginFailed, modal, pluginId, resume, scope]);

  useEffect(() => {
    if (receipt) result.current?.focus();
  }, [receipt]);

  function update(next: Draft) {
    setDraft(next);
    saveDraft(key, next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem("");
    setBadField(undefined);
    try {
      const { fields } = draft;
      const input = pluginId ? { kind: "correction", pluginId, issue: fields.issue ?? "", evidence: fields.evidence ?? "" }
        : { kind: "submission", repositoryUrl: fields.repositoryUrl ?? "", summary: fields.summary ?? "",
          evidence: fields.evidence ?? "", subpath: fields.subpath ?? "", npmPackage: fields.npmPackage ?? "" };
      const body = JSON.stringify(input);
      const pending = draft.pending?.body === body ? draft.pending : { body, key: crypto.randomUUID() };
      update({ fields, pending });
      const response = await fetch("/api/feedback", { cache: "no-store", ...accountMutation("POST", accountId, input, pending.key) });
      const data = await response.json().catch(() => null);
      if (response.status === 400) {
        const name: unknown = data?.field;
        if (typeof name === "string" && Object.hasOwn(feedbackFields, name)) {
          const field = name as FeedbackField;
          setBadField(field);
          setProblem(field === "repositoryUrl" ? "请输入 GitHub 仓库名称（owner/repo）或仓库链接。" : "请检查「" + feedbackFields[field].label + "」的填写格式。");
          (form.current?.elements.namedItem(field) as HTMLElement | null)?.focus();
          return;
        }
      }
      if (!response.ok || typeof data?.id !== "string") {
        throw new RequestError(response.status, data?.error ?? "", Number(response.headers.get("Retry-After")) || 0);
      }
      update({ fields: {} });
      setReceipt(data.id);
      notifyFeedbackChange(accountId);
    } catch (error) {
      setProblem(messageFor(error));
      if (error instanceof RequestError && [401, 409].includes(error.status)) await refresh();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  if (receipt) return <>
    <p className="feedback-receipt" ref={result} tabIndex={-1} role="status">
      已收到，等待人工核对。<br />提交编号 <code>{receipt}</code>
    </p>
    <Link className="back-link" href="/support#requests">查看我的反馈进度</Link>
  </>;
  return <>
  <form ref={form} className="comment-form feedback-form" onSubmit={submit}>
    {pluginId && <p className="comment-date">可以在这里纠正资料、报告问题或分享使用经验。请附上对应的来源，或写明插件版本、运行环境和验证步骤。</p>}
    {(pluginId ? correctionFields : proposalFields).map(name => {
      const { label, max } = feedbackFields[name];
      const fieldProps = {
        id: "feedback-" + name, name, maxLength: max, value: draft.fields[name] ?? "",
        required: pluginId ? true : name === "repositoryUrl", "aria-invalid": badField === name || undefined,
        "aria-describedby": badField === name ? "feedback-error" : undefined,
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          update({ ...draft, fields: { ...draft.fields, [name]: event.target.value } });
          if (badField === name) setBadField(undefined);
        },
      };
      return <label key={name} htmlFor={fieldProps.id}>{label}
        {name === "issue" || name === "summary" || name === "evidence" ? <textarea {...fieldProps} rows={3} />
          : <input {...fieldProps} type="text" placeholder={name === "repositoryUrl" ? "例如 owner/repo" : undefined} />}
      </label>;
    })}
    {problem && <p id="feedback-error" className="inline-problem" role="alert">{problem}</p>}
    <Button type="submit" disabled={busy} waiting={busy}>
      <Send size={16} variant="soft" trigger="none" aria-hidden="true" />
      {pluginId ? "提交反馈" : "提交插件"}
    </Button>
  </form>
  </>;
}
