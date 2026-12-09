"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import UserRound from "kubai-icons-react/icons/user-round";
import Bookmark from "kubai-icons-react/icons/bookmark";
import LogIn from "kubai-icons-react/icons/log-in";
import LogOut from "kubai-icons-react/icons/log-out";
import type { LoginDestination } from "@/lib/community";
import { loginFailureText } from "@/lib/community";
import { NotificationLink } from "./notifications";
import { Avatar } from "../community/avatar";
import { messageFor } from "../community/client";
import { Button } from "../ui/button";
import { useFeedbackToast } from "../ui/feedback-toast";
import { LoginButton } from "./login-dialog";
import { accountTab, useAccount } from "./session";

type Location = { kind: "home" } | { kind: "account" } | { kind: "plugin"; pluginId: string };
const discussionId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function AccountControl({ location }: { location: Location }) {
  const { session, refresh, signOut, saving } = useAccount();
  const [problem, setProblem] = useState("");
  const toast = useFeedbackToast();

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("login") !== "failed" || url.searchParams.has("feedback") ||
        (location.kind === "plugin" && ["#reviews", "#comments"].includes(url.hash))) return;
    const handle = setTimeout(() => {
      setProblem(loginFailureText(url.searchParams.get("error")));
      url.searchParams.delete("login");
      url.searchParams.delete("error");
      url.searchParams.delete("error_description");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    });
    return () => clearTimeout(handle);
  }, [location.kind]);

  function loginDestination(): LoginDestination {
    const { search, hash } = window.location;
    const anchor = hash.slice(1);
    const query = new URLSearchParams(search);
    const directory = search.slice(0, 1200);
    const discussion = query.get("discussion");
    const reply = query.get("reply");
    return location.kind === "home"
      ? { kind: "home", directory, anchor: anchor === "plugins" || anchor === "guide" || anchor === "top" ? anchor : "" }
      : location.kind === "account" ? { kind: "account", tab: accountTab(search) }
      : { ...location, directory, section: anchor === "reviews" || anchor === "comments" ? anchor : "",
        ...(discussion && discussionId.test(discussion) ? { discussion } : {}),
        ...(reply && discussionId.test(reply) ? { reply } : {}),
      };
  }

  const data = session.status === "ready" ? session.data : null;
  return <div className="account-control">
    {data?.viewer && <NotificationLink key={`notifications:${data.viewer.id}`} userId={data.viewer.id} />}
    {session.status === "failed" ? <Button variant="ghost" onClick={refresh}>重试登录状态</Button>
      : data?.viewer ? <details className="account-menu" key={`menu:${data.viewer.id}`} onKeyDown={event => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}>
        <summary aria-label="账户菜单"><Avatar {...data.viewer} /><span>{data.viewer.name}</span></summary>
        <div className="account-menu-panel">
          {data.viewer.publicProfile?.href && (
            <Link href={data.viewer.publicProfile.href} prefetch={false}><UserRound size={16} variant="color" color="var(--teal-11)" trigger="parent" aria-hidden="true" />我的公开主页</Link>
          )}
          <Link href="/account?tab=profile"><UserRound size={16} variant="color" color="var(--violet-11)" trigger="parent" aria-hidden="true" />个人中心</Link>
          <Link href="/account?tab=favorites"><Bookmark size={16} variant="color" color="var(--indigo-11)" trigger="parent" aria-hidden="true" />我的收藏</Link>
          <Button variant="ghost" disabled={saving} onClick={async () => {
            setProblem("");
            try { await signOut(); toast("已退出登录"); }
            catch (error) { toast(messageFor(error), "error"); }
          }}><LogOut size={18} variant="color" color="var(--orange-11)" trigger="parent" aria-hidden="true" />退出登录</Button>
        </div>
      </details>
      : session.status === "loading" ? <Button variant="outline" className="account-login" disabled><LogIn size={18} variant="soft" trigger="none" aria-hidden="true" />登录</Button>
      : <LoginButton variant="outline" className="account-login" destination={loginDestination} loginAvailable={Boolean(data?.loginAvailable)}>
        <LogIn size={18} variant="color" color="var(--violet-11)" trigger="parent" aria-hidden="true" />登录
      </LoginButton>}
    {problem && <p className="inline-problem account-problem" role="alert">{problem}</p>}
  </div>;
}
