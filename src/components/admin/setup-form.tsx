"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminApi, errorText } from "./api";

export function SetupPasswordForm() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [done, setDone] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("password") ?? "");
    if (password !== String(data.get("confirmPassword") ?? "")) {
      setMessage({ kind: "error", text: "两次密码不一致。" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await adminApi<{ username?: string }>("POST", "/admin/api/auth/setup-password", {
        token: String(data.get("token") ?? "").trim(),
        password,
      });
      setDone(true);
      setMessage({ kind: "ok", text: "密码已设置" + (result.username ? "（" + result.username + "）" : "") + "。请返回登录页登录。" });
      form.reset();
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return <div className="admin-stack">
      <p className="admin-form-ok" role="status">{message?.text}</p>
      <p><Link className="admin-link" href="/admin/login">前往后台登录</Link></p>
    </div>;
  }

  return (
    <form className="admin-form" method="post" onSubmit={submit}>
      <label className="admin-field">
        一次性设置凭证
        <Input name="token" required autoComplete="one-time-code" spellCheck={false} maxLength={43} pattern="[A-Za-z0-9_-]{43}" />
      </label>
      <label className="admin-field">
        新密码（12 到 128 位）
        <Input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
      </label>
      <label className="admin-field">
        再次输入新密码
        <Input name="confirmPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
      </label>
      {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="alert">{message.text}</p> : null}
      <Button type="submit" waiting={busy}>设置密码</Button>
      <p className="admin-meta">凭证 15 分钟内有效且只能使用一次。设置完成后不会自动登录。</p>
    </form>
  );
}
