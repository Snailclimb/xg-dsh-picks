"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import type { AccountViewer } from "@/lib/community";
import { communityRequest, messageFor } from "../community/client";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../ui/dialog";
import { accountMutation, useAccount } from "./session";
import { ProfileSettings } from "./profile-settings";
import { WechatChallenge } from "./wechat-challenge";

const results: Record<string, string> = {
  linked: "已绑定 GitHub。",
  cancelled: "已取消 GitHub 授权。",
  conflict: "此 GitHub 账号已绑定。请用原登录方式访问对应账号。",
  expired: "请退出后用原登录方式重新登录，再发起绑定。",
  failed: "GitHub 绑定未完成，请重新发起。",
};

export function LoginMethods({ viewer }: { viewer: AccountViewer }) {
  const { session, refresh } = useAccount();
  const result = useSearchParams().get("githubLink");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const data = session.status === "ready" ? session.data : null;
  const methods = data?.loginMethods ?? { github: true, wechat: false };
  const providers = data?.loginProviders;

  async function bindGithub() {
    setError("");
    setBusy(true);
    try {
      const { url } = await communityRequest<{ url: string }>("/api/account/link/github", accountMutation("POST", viewer.id, {}));
      const target = new URL(url);
      if (target.origin !== "https://github.com" || target.pathname !== "/login/oauth/authorize") throw new Error("Invalid redirect");
      window.location.assign(target.href);
    } catch (error) {
      setError(messageFor(error));
      setBusy(false);
    }
  }

  return <div className="account-settings">
    <ProfileSettings viewer={viewer} />
    <section aria-labelledby="login-methods-title" className="account-login-methods">
      <h2 id="login-methods-title" className="section-title">登录方式</h2>
      <ul className="account-method-list">
        <li><span>GitHub</span>{methods.github ? <span>已绑定</span>
          : providers?.github && methods.wechat ? <Button variant="outline" disabled={busy} onClick={bindGithub}>绑定 GitHub</Button>
          : <span>暂不可用</span>}</li>
        {(providers?.wechat || methods.wechat) && <li><span>公众号微信</span>
          {methods.wechat ? <span>已绑定</span> : providers?.wechat && <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild><Button variant="outline">绑定公众号微信</Button></DialogTrigger>
            <DialogContent className="login-dialog signin-dialog">
              <DialogTitle>绑定公众号微信</DialogTitle>
              <DialogDescription className="sr-only">输入公众号发来的验证码，将微信绑定到当前账号。</DialogDescription>
              {open && <WechatChallenge provider={providers.wechat} accountId={viewer.id}
                onLinked={() => { setOpen(false); setNotice("已绑定公众号微信。"); void refresh(); }} />}
            </DialogContent>
          </Dialog>}
        </li>}
      </ul>
      {(notice || (result && Object.hasOwn(results, result))) && <p role="status">{notice || results[result!]}</p>}
      {error && <p className="inline-problem" role="alert">{error}</p>}
    </section>
  </div>;
}
