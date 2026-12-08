"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminApi, errorText } from "./api";

type Message = { kind: "ok" | "error"; text: string } | null;

function SetupToken({ token, setup }: { token: string; setup: { id: string; expiresAt: string } }) {
  return (
    <div className="admin-note" role="status">
      <strong>一次性设置凭证（只显示这一次）</strong>
      <code className="admin-command admin-mt">{token}</code>
      <p className="admin-meta">15 分钟内有效，交付后由对方在 /admin/setup 粘贴。有效期至 {new Date(setup.expiresAt).toLocaleString("zh-CN", { hour12: false })}。刷新页面后不再显示。</p>
    </div>
  );
}

export function SiteUserActions({ id, status, name }: { id: string; status: string; name: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<Message>(null);

  async function run(action: "suspend" | "resume" | "revoke-sessions") {
    if (!reason.trim() || !confirmed) return;
    setBusy(action);
    setMessage(null);
    try {
      const result = await adminApi<{ changed: boolean; sessionsRevoked: number; replayed: boolean }>(
        "POST", "/admin/api/site-users/" + encodeURIComponent(id) + "/actions",
        { action, reason }, true,
      );
      const text = action === "suspend"
        ? result.changed ? "已停用并撤销全部站点会话。" : "账号已是停用状态，未重复修改。"
        : action === "resume"
          ? result.changed ? "已恢复。用户需要用原登录方式重新登录。" : "账号已是正常状态，未重复修改。"
          : "已撤销 " + result.sessionsRevoked + " 个站点会话。";
      setMessage({ kind: "ok", text });
      setReason("");
      setConfirmed(false);
      void queryClient.invalidateQueries({ queryKey: ["admin-users", "site"] });
      router.refresh();
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="admin-card">
      <h2 className="admin-card-title">账号操作</h2>
      <p className="admin-meta">停用会保留 {name} 的收藏、评分和评论归属，并撤销全部站点会话。恢复不会自动建立会话。</p>
      <label className="admin-field admin-mt">
        理由（必填）
        <textarea value={reason} rows={3} maxLength={500} onChange={(event) => setReason(event.currentTarget.value)} />
      </label>
      <label className="admin-field">
        <span><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} /> 我已确认要执行这项操作</span>
      </label>
      <div className="admin-row-actions">
        {status === "active"
          ? <Button variant="outline" disabled={!reason.trim() || !confirmed || Boolean(busy)} waiting={busy === "suspend"} onClick={() => run("suspend")}>停用账号</Button>
          : <Button disabled={!reason.trim() || !confirmed || Boolean(busy)} waiting={busy === "resume"} onClick={() => run("resume")}>恢复账号</Button>}
        <Button variant="outline" disabled={!reason.trim() || !confirmed || Boolean(busy)} waiting={busy === "revoke-sessions"} onClick={() => run("revoke-sessions")}>撤销全部会话</Button>
      </div>
      {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
    </div>
  );
}

type StaffView = { id: string; username: string; role: "admin" | "editor"; status: string; hasPassword: boolean; selfId: string };

export function StaffActions({ staff }: { staff: StaffView }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [role, setRole] = useState(staff.role);
  const [roleReason, setRoleReason] = useState("");
  const [roleConfirmed, setRoleConfirmed] = useState(false);
  const [statusReason, setStatusReason] = useState("");
  const [statusConfirmed, setStatusConfirmed] = useState(false);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokeConfirmed, setRevokeConfirmed] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [resetReason, setResetReason] = useState("");
  const [resetConfirmed, setResetConfirmed] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<Message>(null);
  const [token, setToken] = useState<{ token: string; setup: { id: string; expiresAt: string } } | null>(null);
  const [replay, setReplay] = useState<string>("");

  async function act(action: "role" | "disable" | "enable" | "reset" | "revoke-sessions", body: Record<string, unknown>) {
    setBusy(action);
    setMessage(null);
    try {
      const result = await adminApi<{
        changed?: boolean;
        sessionsRevoked?: number;
        setup?: { id: string; expiresAt: string };
        setupToken?: string | null;
        replayed?: boolean;
        staff?: { status: string; role: string };
      }>("POST", "/admin/api/staff/" + encodeURIComponent(staff.id) + "/actions", { action, ...body }, true);
      if (action === "reset") {
        if (result.setupToken && result.setup) setToken({ token: result.setupToken, setup: result.setup });
        else setReplay(result.setup?.id ?? "已处理");
        setMessage({ kind: "ok", text: "已重置为待设置密码，旧会话已撤销。" });
        setCurrentPassword("");
        setResetReason("");
        setResetConfirmed(false);
      } else if (action === "role") {
        if (result.staff?.role === "admin" || result.staff?.role === "editor") setRole(result.staff.role);
        setMessage({ kind: "ok", text: result.changed === false ? "角色未变化。" : "角色已更新，旧会话已撤销。" });
        setRoleReason("");
        setRoleConfirmed(false);
      } else if (action === "revoke-sessions") {
        setMessage({ kind: "ok", text: result.sessionsRevoked
          ? "已撤销 " + result.sessionsRevoked + " 个后台会话。"
          : "没有可撤销的后台会话。" });
        setRevokeReason("");
        setRevokeConfirmed(false);
      } else {
        setMessage({ kind: "ok", text: action === "disable"
          ? (result.changed === false ? "账号已是停用状态。" : "账号已停用，旧会话已撤销。")
          : result.staff?.status === "pending_setup"
            ? "账号已回到待设置密码，请重置后签发设置凭证。"
            : (result.changed === false ? "账号无需启用。" : "账号已启用。不会自动建立会话。") });
        setStatusReason("");
        setStatusConfirmed(false);
      }
      void queryClient.invalidateQueries({ queryKey: ["admin-users", "staff"] });
      router.refresh();
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="admin-stack">
      {staff.role === "admin" && staff.status === "active" && staff.id === staff.selfId ? (
        <div className="admin-note">当前登录的就是这个账号。降级或停用会立即撤销本页会话，请确认还有其他启用的管理员。</div>
      ) : null}

      <div className="admin-card">
        <h2 className="admin-card-title">角色</h2>
        <div className="admin-form-grid admin-mt">
          <label className="admin-field">角色
            <select value={role} onChange={(event) => setRole(event.currentTarget.value as "admin" | "editor")}>
              <option value="admin">管理员</option>
              <option value="editor">编辑</option>
            </select>
          </label>
          <label className="admin-field">理由（必填）
            <Input value={roleReason} maxLength={500} onChange={(event) => setRoleReason(event.currentTarget.value)} />
          </label>
        </div>
        <label className="admin-field">
          <span><input type="checkbox" checked={roleConfirmed} onChange={(event) => setRoleConfirmed(event.currentTarget.checked)} /> 确认修改角色</span>
        </label>
        <div className="admin-row-actions">
          <Button disabled={role === staff.role || !roleReason.trim() || !roleConfirmed || Boolean(busy)}
            waiting={busy === "role"} onClick={() => act("role", { role, reason: roleReason })}>保存角色</Button>
        </div>
      </div>

      <div className="admin-card">
        <h2 className="admin-card-title">停用与恢复</h2>
        <p className="admin-meta">停用会撤销全部后台会话并作废未使用的设置凭证。</p>
        <label className="admin-field admin-mt">理由（停用必填）
          <textarea value={statusReason} rows={2} maxLength={500} onChange={(event) => setStatusReason(event.currentTarget.value)} />
        </label>
        <label className="admin-field">
          <span><input type="checkbox" checked={statusConfirmed} onChange={(event) => setStatusConfirmed(event.currentTarget.checked)} /> 确认{staff.status === "disabled" ? "启用" : "停用"}</span>
        </label>
        <div className="admin-row-actions">
          {staff.status === "disabled"
            ? <Button disabled={!statusConfirmed || Boolean(busy)} waiting={busy === "enable"}
              onClick={() => act("enable", { reason: statusReason })}>启用账号</Button>
            : <Button variant="outline" disabled={!statusReason.trim() || !statusConfirmed || Boolean(busy)} waiting={busy === "disable"}
              onClick={() => act("disable", { reason: statusReason })}>停用账号</Button>}
        </div>
      </div>

      <div className="admin-card">
        <h2 className="admin-card-title">撤销会话</h2>
        <p className="admin-meta">不改变账号状态或密码。</p>
        <label className="admin-field admin-mt">理由（必填）
          <Input value={revokeReason} maxLength={500} onChange={(event) => setRevokeReason(event.currentTarget.value)} />
        </label>
        <label className="admin-field">
          <span><input type="checkbox" checked={revokeConfirmed} onChange={(event) => setRevokeConfirmed(event.currentTarget.checked)} /> 确认撤销全部后台会话</span>
        </label>
        <div className="admin-row-actions">
          <Button variant="outline" disabled={!revokeReason.trim() || !revokeConfirmed || Boolean(busy)}
            waiting={busy === "revoke-sessions"} onClick={() => act("revoke-sessions", { reason: revokeReason })}>撤销会话</Button>
        </div>
      </div>

      <div className="admin-card">
        <h2 className="admin-card-title">重置密码</h2>
        <p className="admin-meta">重置后回到待设置密码，旧会话与旧密码都会失效。</p>
        <label className="admin-field admin-mt">当前管理员密码
          <Input type="password" autoComplete="current-password" value={currentPassword} maxLength={128}
            onChange={(event) => setCurrentPassword(event.currentTarget.value)} />
        </label>
        <label className="admin-field">理由（可选）
          <Input value={resetReason} maxLength={500} onChange={(event) => setResetReason(event.currentTarget.value)} />
        </label>
        <label className="admin-field">
          <span><input type="checkbox" checked={resetConfirmed} onChange={(event) => setResetConfirmed(event.currentTarget.checked)} /> 确认重置</span>
        </label>
        <div className="admin-row-actions">
          {staff.status === "disabled" ? <span className="admin-meta">已停用账号需先启用，再重置密码。</span> : null}
          <Button disabled={staff.status === "disabled" || !currentPassword || !resetConfirmed || Boolean(busy)} waiting={busy === "reset"}
            onClick={() => act("reset", { currentPassword, reason: resetReason })}>重置并生成设置凭证</Button>
        </div>
        {token ? <div className="admin-mt"><SetupToken token={token.token} setup={token.setup} /></div> : null}
        {replay ? <p className="admin-form-ok admin-mt">该请求已重放，凭证只在首次成功响应显示（设置记录 {replay}）。</p> : null}
      </div>

      {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
    </div>
  );
}

export function CreateStaffForm() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [token, setToken] = useState<{ token: string; setup: { id: string; expiresAt: string } } | null>(null);
  const [replay, setReplay] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setMessage(null);
    setToken(null);
    setReplay("");
    try {
      const result = await adminApi<{
        staff: { username: string };
        setup: { id: string; expiresAt: string };
        setupToken: string | null;
        replayed: boolean;
      }>("POST", "/admin/api/staff", {
        username: String(data.get("username") ?? ""),
        displayName: String(data.get("displayName") ?? ""),
        role: String(data.get("role") ?? "editor"),
        currentPassword: String(data.get("currentPassword") ?? ""),
      }, true);
      if (result.setupToken) setToken({ token: result.setupToken, setup: result.setup });
      else setReplay(result.setup.id);
      setMessage({ kind: "ok", text: "已创建 " + result.staff.username + "，状态为待设置密码。" });
      form.reset();
      void queryClient.invalidateQueries({ queryKey: ["admin-users", "staff"] });
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-card">
      <h2 className="admin-card-title">创建后台账号</h2>
      <p className="admin-meta">新账号没有密码，需要一次性设置凭证。</p>
      <form className="admin-form" onSubmit={submit}>
        <div className="admin-form-grid">
          <label className="admin-field">用户名<Input name="username" required minLength={3} maxLength={32} pattern="[a-z0-9][a-z0-9._-]{2,31}" autoComplete="off" /></label>
          <label className="admin-field">显示名称<Input name="displayName" required maxLength={80} autoComplete="off" /></label>
          <label className="admin-field">角色
            <select name="role" defaultValue="editor">
              <option value="editor">编辑</option>
              <option value="admin">管理员</option>
            </select>
          </label>
          <label className="admin-field">当前管理员密码
            <Input name="currentPassword" type="password" required maxLength={128} autoComplete="current-password" />
          </label>
        </div>
        {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
        {token ? <SetupToken token={token.token} setup={token.setup} /> : null}
        {replay ? <p className="admin-form-ok">该请求已重放，凭证只在首次成功响应显示（设置记录 {replay}）。</p> : null}
        <Button type="submit" waiting={busy}>创建账号</Button>
      </form>
    </div>
  );
}

export function ChangePasswordForm() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [done, setDone] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const newPassword = String(data.get("newPassword") ?? "");
    if (newPassword !== String(data.get("confirmPassword") ?? "")) {
      setMessage({ kind: "error", text: "两次新密码不一致。" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await adminApi("POST", "/admin/api/auth/change-password", {
        currentPassword: String(data.get("currentPassword") ?? ""),
        newPassword,
      });
      setDone(true);
      setMessage({ kind: "ok", text: "密码已更新，全部旧会话已撤销。" });
      form.reset();
    } catch (error) {
      setMessage({ kind: "error", text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return <div className="admin-card">
      <h2 className="admin-card-title">密码已更新</h2>
      <p className="admin-meta">所有后台会话都已撤销，包括当前页面。请用新密码重新登录。</p>
      <p><a className="admin-link" href="/admin/login">前往登录</a></p>
    </div>;
  }

  return (
    <div className="admin-card">
      <form className="admin-form" onSubmit={submit}>
        <label className="admin-field">当前密码
          <Input name="currentPassword" type="password" required maxLength={128} autoComplete="current-password" />
        </label>
        <label className="admin-field">新密码（12 到 128 位）
          <Input name="newPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
        </label>
        <label className="admin-field">再次输入新密码
          <Input name="confirmPassword" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
        </label>
        {message ? <p className={message.kind === "ok" ? "admin-form-ok" : "admin-form-error"} role="status">{message.text}</p> : null}
        <Button type="submit" waiting={busy}>更新密码</Button>
      </form>
    </div>
  );
}
