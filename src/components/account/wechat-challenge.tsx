"use client";

import Image from "next/image";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { LoginDestination, LoginProviders } from "@/lib/community";
import { Button } from "../ui/button";
import { communityRequest, messageFor, mutation, RequestError } from "../community/client";
import { accountMutation } from "./session";

type Challenge = { id: string; expiresAt: string };
const path = "/api/auth/wechat";

export function WechatChallenge({ provider, destination, accountId, beforeRedirect, onLinked }: {
  provider: NonNullable<LoginProviders["wechat"]>;
  destination?: LoginDestination;
  accountId?: string;
  beforeRedirect?: () => void;
  onLinked?: () => void;
}) {
  const purpose = accountId ? "link" : "login";
  const [challenge, setChallenge] = useState<Challenge>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const current = useRef<Challenge | undefined>(undefined);
  const operation = useRef({ revision: 0 });
  const completed = useRef(false);
  const submitting = useRef(false);
  const inputId = useId();

  function cancel(id: string) {
    return communityRequest(path + "/" + id, { method: "DELETE", keepalive: true }).catch(error => {
      if (!(error instanceof RequestError && error.status === 404)) throw error;
    });
  }

  const issueOnOpen = useEffectEvent(() => { void issue(); });

  useEffect(() => {
    const timer = window.setTimeout(issueOnOpen, 0);
    const request = operation.current;
    return () => {
      window.clearTimeout(timer);
      ++request.revision;
      if (current.current && !completed.current) void cancel(current.current.id).catch(() => {});
      current.current = undefined;
    };
  }, [accountId]);

  async function issue() {
    const revision = ++operation.current.revision;
    const previous = current.current;
    setChallenge(undefined);
    setProblem("");
    setConfirmation("");
    setBusy(true);
    try {
      if (previous) await cancel(previous.id);
      if (revision !== operation.current.revision) return;
      current.current = undefined;
      const next = await communityRequest<Challenge>(path, accountId
        ? accountMutation("POST", accountId, { purpose, method: "verification-code" })
        : mutation("POST", { purpose, destination, method: "verification-code" }));
      if (revision !== operation.current.revision) {
        await cancel(next.id);
        return;
      }
      current.current = next;
      setChallenge(next);
      return next;
    } catch (error) {
      if (revision === operation.current.revision) setProblem(messageFor(error));
    } finally {
      if (revision === operation.current.revision) setBusy(false);
    }
  }

  async function complete(active: Challenge, verificationCode: string) {
    if (current.current?.id !== active.id) return;
    const url = path + "/" + active.id + "/complete";
    const result = await communityRequest<{ destination: string }>(url, accountId
      ? accountMutation("POST", accountId, { verificationCode })
      : mutation("POST", { verificationCode }));
    if (current.current?.id !== active.id) return;
    completed.current = true;
    if (accountId) {
      onLinked?.();
      return;
    }
    const target = new URL(result.destination, window.location.origin);
    if (target.origin !== window.location.origin) throw new Error("Invalid login destination");
    beforeRedirect?.();
    if (target.pathname === window.location.pathname && target.search === window.location.search) {
      // Navigating to the same URL with a fragment may keep the old page and account state.
      window.history.replaceState(null, "", target.href);
      window.location.reload();
    } else {
      window.location.assign(target.href);
    }
  }

  async function submitCode(code: string) {
    if (submitting.current || busy || !challenge || !/^\d{6}$/.test(code)) return;
    submitting.current = true;
    setProblem("");
    setBusy(true);
    try {
      const active = Date.parse(challenge.expiresAt) <= Date.now() ? await issue() : challenge;
      if (!active) return;
      setBusy(true);
      await complete(active, code);
    } catch (error) {
      if (!current.current) return;
      setProblem(messageFor(error));
      setConfirmation("");
      if (error instanceof RequestError && error.code === "WECHAT_CHALLENGE_GONE") {
        setChallenge(undefined);
        setProblem("本次验证已过期，请重试后输入验证码。");
      } else if (error instanceof RequestError && error.code === "IDENTITY_ALREADY_LINKED") {
        setChallenge(undefined);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <div className="wechat-signin">
    <p className="signin-account">微信扫码关注「{provider.name}」，即可收到验证码</p>
    <Image className="signin-qr" src={provider.qr} alt={provider.name + "公众号二维码"} width={172} height={172} unoptimized />
    <div className="signin-instruction">
      <label htmlFor={inputId}>输入公众号发来的 6 位验证码</label>
      <input id={inputId} className="signin-code-input" type="text" inputMode="numeric"
        autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="000000"
        readOnly={!challenge || busy} value={confirmation} onChange={event => {
          const value = event.target.value.replace(/[^0-9]/g, "");
          setConfirmation(value);
          setProblem("");
          if (value.length === 6) void submitCode(value);
        }} />
      <small>已关注或没收到？在公众号对话里回复「验证码」。</small>
    </div>
    {busy && <p role="status">{challenge ? (accountId ? "正在绑定…" : "正在登录…") : "正在准备验证…"}</p>}
    {problem && <p className="inline-problem" role="alert">{problem}</p>}
    {!challenge && !busy && problem && <Button variant="outline" onClick={issue}>重试</Button>}
  </div>;
}
