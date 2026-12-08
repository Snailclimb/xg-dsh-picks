"use client";

import { useId, useRef, useState, type ComponentProps, type RefObject } from "react";
import ChevronRight from "kubai-icons-react/icons/chevron-right";
import type { LoginDestination } from "@/lib/community";
import { messageFor } from "../community/client";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { GitHubMark } from "../ui/github-mark";
import { WechatMark } from "../ui/wechat-mark";
import { startLogin, useAccount } from "./session";
import { WechatChallenge } from "./wechat-challenge";

function WechatLoginOption(props: Pick<ComponentProps<typeof WechatChallenge>, "provider" | "destination" | "beforeRedirect">) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();

  return <>
    <Button variant="outline" className="signin-option" aria-expanded={expanded} aria-controls={panelId}
      onClick={() => setExpanded(value => !value)}>
      <WechatMark size={20} />
      微信登录
      <ChevronRight size={16} className="signin-chevron" variant="soft" trigger="none" aria-hidden="true" />
    </Button>
    <div id={panelId} hidden={!expanded}>
      {expanded && <WechatChallenge {...props} />}
    </div>
  </>;
}

export function LoginDialog({ open, onOpenChange, destination, loginAvailable, returnFocus, beforeRedirect }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  destination: LoginDestination;
  loginAvailable: boolean;
  returnFocus?: RefObject<HTMLButtonElement | null>;
  beforeRedirect?: () => void;
}) {
  const { session } = useAccount();
  const providers = session.status === "ready" ? session.data.loginProviders : undefined;
  const github = providers?.github ?? loginAvailable;
  const wechat = providers?.wechat;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const trigger = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  async function signIn() {
    setProblem("");
    setBusy(true);
    try { await startLogin(destination, "github", beforeRedirect); }
    catch (error) { setProblem(messageFor(error)); setBusy(false); }
  }

  return <Dialog open={open} onOpenChange={(next) => {
    if (!next) setProblem("");
    onOpenChange(next);
  }}>
    <DialogContent className="login-dialog signin-dialog" onOpenAutoFocus={(event) => {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (title.current) {
        event.preventDefault();
        title.current.focus();
      }
    }} onCloseAutoFocus={(event) => {
      const target = returnFocus?.current ?? trigger.current;
      if (!target?.isConnected) return;
      event.preventDefault();
      target.focus({ preventScroll: true });
    }}>
      <DialogTitle ref={title} tabIndex={-1}>选择登录方式</DialogTitle>
      <DialogDescription className="sr-only">选择一个账号以继续登录。</DialogDescription>
      <div className="signin-options">
        {github && <Button variant="outline" className="signin-option" disabled={busy} aria-busy={busy || undefined} onClick={signIn}>
          <GitHubMark size={20} />GitHub 登录
          <ChevronRight size={16} className="signin-chevron" variant="soft" trigger="none" aria-hidden="true" />
        </Button>}
        {open && wechat && !busy && <WechatLoginOption provider={wechat} destination={destination} beforeRedirect={beforeRedirect} />}
      </div>
      {!github && !wechat && <p className="inline-problem" role="alert">登录暂不可用。</p>}
      {busy && <p className="login-busy" role="status">正在跳转到 GitHub…</p>}
      {problem && <p className="inline-problem" role="alert">{problem}</p>}
    </DialogContent>
  </Dialog>;
}

export function LoginButton({ destination, loginAvailable, children, dialogOpen, onDialogOpenChange, ...props }: {
  destination: () => LoginDestination;
  loginAvailable: boolean;
  dialogOpen?: boolean;
  onDialogOpenChange?: (open: boolean) => void;
} & Omit<ComponentProps<typeof Button>, "onClick" | "disabled">) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<LoginDestination>();
  const trigger = useRef<HTMLButtonElement>(null);
  const changeOpen = onDialogOpenChange ?? setOpen;

  return <>
    <Button {...props} ref={trigger} onClick={() => { setTarget(destination()); changeOpen(true); }}>{children}</Button>
    {target && <LoginDialog open={dialogOpen ?? open} onOpenChange={changeOpen} destination={target} loginAvailable={loginAvailable} returnFocus={trigger} />}
  </>;
}
