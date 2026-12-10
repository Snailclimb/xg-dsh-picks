import Link from "next/link";
import { AdminBadge } from "@/components/admin/primitives";
import { notFound } from "next/navigation";
import { AdminForbidden, AdminPageHead } from "@/components/admin/chrome";
import { StaffActions } from "@/components/admin/users";
import { safeAdminListPath } from "@/server/admin/nav";
import { adminPageIdentity } from "@/server/admin/page";
import { staffDetail } from "@/server/admin/staff-admin";

export const dynamic = "force-dynamic";

const statusLabels: Record<string, string> = {
  pending_setup: "待设置密码",
  active: "启用",
  disabled: "已停用",
};

function time(value: Date | null) {
  return value ? value.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
}

export default async function StaffPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (identity.role !== "admin") return <AdminForbidden />;

  const { id } = await params;
  const detail = /^[0-9a-f-]{36}$/i.test(id) ? await staffDetail(id).catch(() => null) : null;
  if (!detail) notFound();
  const query = await searchParams;
  const returnPath = safeAdminListPath(
    typeof query.return === "string" ? query.return : null,
    "/admin/users?tab=staff",
  );

  return (
    <>
      <AdminPageHead breadcrumb={<Link className="admin-link" href={returnPath}>返回用户列表</Link>}
        title={detail.username} subtitle={detail.name} />
      <div className="admin-card">
        <dl className="admin-detail">
          <dt>用户名</dt><dd>{detail.username}</dd>
          <dt>显示名</dt><dd>{detail.name}</dd>
          <dt>角色</dt><dd>{detail.role === "admin" ? "管理员" : "编辑"}</dd>
          <dt>状态</dt><dd><AdminBadge dot tone={detail.status === "active" ? "success" : detail.status === "pending_setup" ? "warning" : "danger"}>{statusLabels[detail.status]}</AdminBadge></dd>
          <dt>创建时间</dt><dd>{time(detail.createdAt)}</dd>
          <dt>最近登录</dt><dd>{time(detail.lastLoginAt)}</dd>
          <dt>密码凭据</dt><dd>{detail.hasPassword ? "已设置" : "未设置"}</dd>
          <dt>后台会话</dt><dd>{detail.sessionCount}</dd>
          <dt>未用设置凭证</dt><dd>{detail.openSetup
            ? "有效期至 " + detail.openSetup.expiresAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) + "（" + (detail.openSetup.purpose === "reset" ? "重置" : "初次设置") + "）"
            : "无"}</dd>
        </dl>
      </div>
      <div className="admin-mt">
        <StaffActions staff={{
          id: detail.id, username: detail.username, role: detail.role,
          status: detail.status, hasPassword: detail.hasPassword, selfId: identity.id,
        }} />
      </div>
      <p className="admin-meta admin-mt">不显示密码摘要、设置凭证明文、令牌或会话内容。</p>
    </>
  );
}
