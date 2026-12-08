"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type State = { kind: "idle" } | { kind: "error"; message: string } | { kind: "busy" };

export function LoginForm({ next }: { next: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const router = useRouter();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.kind === "busy") return;
    const form = new FormData(event.currentTarget);
    setState({ kind: "busy" });
    try {
      const response = await fetch("/admin/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: String(form.get("username") ?? ""), password: String(form.get("password") ?? "") }),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) {
        if (response.status === 429) {
          const seconds = Number(response.headers.get("Retry-After")) || 0;
          setState({ kind: "error", message: seconds
            ? `尝试次数过多，请在约 ${Math.max(1, Math.ceil(seconds / 60))} 分钟后重试。`
            : "尝试次数过多，请稍后重试。" });
          return;
        }
        setState({ kind: "error", message: body?.error === "CROSS_ORIGIN"
          ? "请求来源不受信任，请用配置的后台地址打开此页。"
          : "用户名或密码不正确。" });
        return;
      }
      router.replace(next);
      router.refresh();
    } catch {
      setState({ kind: "error", message: "登录请求未完成，请确认本机服务仍在运行。" });
    }
  }

  return (
    <form className="admin-form" method="post" onSubmit={submit}>
      <label className="admin-field">
        用户名
        <Input name="username" autoComplete="username" required maxLength={64} autoFocus />
      </label>
      <label className="admin-field">
        密码
        <Input name="password" type="password" autoComplete="current-password" required maxLength={128} />
      </label>
      {state.kind === "error" ? <p className="admin-form-error" role="alert">{state.message}</p> : null}
      <Button type="submit" waiting={state.kind === "busy"}>登录后台</Button>
      <p className="admin-meta">请使用后台账号登录。</p>
    </form>
  );
}
