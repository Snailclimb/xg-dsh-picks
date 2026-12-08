import Link from "next/link";
import { AdminEmpty, AdminForbidden, AdminPageHead } from "@/components/admin/chrome";
import { CreateStaffForm } from "@/components/admin/users";
import { UserList } from "@/components/admin/user-list";
import { listPath } from "@/server/admin/nav";
import { adminPageIdentity } from "@/server/admin/page";
import { decodeSiteUserCursor, listSiteUsers } from "@/server/admin/site-users";
import { decodeStaffCursor, listStaff } from "@/server/admin/staff-admin";

export const dynamic = "force-dynamic";

export default async function UsersPage({ searchParams }: {
  searchParams: Promise<{
    tab?: string | string[]; q?: string | string[]; status?: string | string[];
    method?: string | string[]; cursor?: string | string[];
  }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (identity.role !== "admin") return <AdminForbidden />;

  const params = await searchParams;
  const tab = params.tab === "staff" ? "staff" : "site";
  const q = (typeof params.q === "string" ? params.q : "").trim().slice(0, 80);
  const cursor = typeof params.cursor === "string" ? params.cursor.slice(0, 200) : "";
  const status = tab === "site"
    ? (params.status === "active" || params.status === "suspended" ? params.status : "")
    : (params.status === "pending_setup" || params.status === "active" || params.status === "disabled" ? params.status : "");
  const method = tab === "site" && ["github", "wechat", "none"].includes(String(params.method))
    ? String(params.method) : "";

  const siteCursor = tab === "site" ? decodeSiteUserCursor(cursor) : null;
  const staffCursor = tab === "staff" ? decodeStaffCursor(cursor) : null;
  const invalidCursor = Boolean(cursor) && (tab === "site" ? !siteCursor : !staffCursor);
  const filters = { tab, q, status, method, cursor } as const;
  const initial = invalidCursor ? undefined : await (tab === "site"
    ? listSiteUsers({ q, status, method, cursor: siteCursor })
    : listStaff({ q, status, cursor: staffCursor })).catch(() => undefined);

  return (
    <>
      <AdminPageHead title="用户管理" />
      <div className="admin-tabs" role="tablist" aria-label="用户类型">
        <Link role="tab" aria-selected={tab === "site"} className={tab === "site" ? "is-current" : ""}
          href="/admin/users?tab=site">站点用户</Link>
        <Link role="tab" aria-selected={tab === "staff"} className={tab === "staff" ? "is-current" : ""}
          href="/admin/users?tab=staff">后台账号</Link>
      </div>

      <form className="admin-filters" method="get" action="/admin/users">
        <input type="hidden" name="tab" value={tab} />
        <input name="q" defaultValue={q} placeholder={tab === "site" ? "搜索显示名、短 ID 或完整 ID" : "搜索用户名或显示名"} aria-label="搜索用户" />
        <select name="status" defaultValue={status} aria-label="账号状态">
          <option value="">全部状态</option>
          {tab === "site" ? <>
            <option value="active">正常</option>
            <option value="suspended">已停用</option>
          </> : <>
            <option value="pending_setup">待设置密码</option>
            <option value="active">启用</option>
            <option value="disabled">已停用</option>
          </>}
        </select>
        {tab === "site" ? <select name="method" defaultValue={method} aria-label="登录方式">
          <option value="">全部登录方式</option>
          <option value="github">GitHub</option>
          <option value="wechat">公众号</option>
          <option value="none">无登录方式</option>
        </select> : null}
        <button type="submit" className="admin-filter-button">筛选</button>
        {q || status || method ? <Link className="admin-meta" href={"/admin/users?tab=" + tab}>清除条件</Link> : null}
      </form>

      {invalidCursor ? <>
        {tab === "staff" && <div className="admin-mb"><CreateStaffForm /></div>}
        <AdminEmpty title="分页游标无效"><Link href={listPath("/admin/users", { ...filters, cursor: null })}>回到第一页</Link></AdminEmpty>
      </> : <UserList initial={initial} filters={filters} />}
    </>
  );
}
