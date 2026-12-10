import Link from "next/link";
import { AdminEmpty, AdminPageHead } from "@/components/admin/chrome";
import { AdminBadge } from "@/components/admin/primitives";
import { auditFieldLabels } from "@/server/admin/audit-display";
import { auditActions, decodeAuditCursor, listAudit } from "@/server/admin/audit";
import { adminPageIdentity } from "@/server/admin/page";

export const dynamic = "force-dynamic";

const actionLabels: Record<string, string> = {
  "comment.approve": "通过评论", "comment.reject": "拒绝评论",
  "report.hide": "隐藏评论", "report.restore": "恢复评论", "report.dismiss": "驳回举报",
  "nickname.approve": "通过昵称", "nickname.reject": "拒绝昵称",
  "feedback.accept": "采纳反馈", "feedback.resolve": "处理反馈", "feedback.reject": "拒绝反馈",
  "contribution.senior.confirm": "确认资深贡献者", "contribution.senior.revoke": "撤销资深贡献者",
  "plugin.announcement.publish": "发布更新公告", "repository_sync.enqueue": "提交采集任务",
  "admin.init": "初始化管理员",
  "staff.create": "创建后台账号",
  "staff.reset": "重置后台密码",
  "staff.role": "变更后台角色",
  "staff.disable": "停用后台账号",
  "staff.enable": "启用后台账号",
  "staff.sessions.revoke": "撤销后台会话",
  "staff.password.change": "本人修改密码",
  "staff.password.setup": "凭证设置密码",
  "staff.rescue": "本机救援重置",
  "auth.login.success": "登录成功",
  "auth.login.failure": "登录失败",
  "auth.logout": "退出登录",
  "auth.reauth.failure": "重新验证失败",
  "site_user.suspend": "停用站点用户",
  "site_user.resume": "恢复站点用户",
  "site_user.sessions.revoke": "撤销站点会话",
  "catalog.seed": "导入种子基线",
  "candidate.create": "录入候选",
  "candidate.review": "审核候选",
  "plugin.draft.ready": "草稿标记就绪",
  "plugin.unpublish": "插件下架",
  "plugin.restore": "插件恢复",
  "group.delete": "移除分组",
  "logo.upload": "上传 Logo",
  "release.export": "生成审阅包",
  "release.publish": "CLI 发布",
  "release.rollback": "CLI 回退",
  "release.baseline": "构建受管基线",
};

function href(action: string, result: string, cursor?: string | null) {
  const params = new URLSearchParams();
  if (action) params.set("action", action);
  if (result) params.set("result", result);
  if (cursor) params.set("cursor", cursor);
  const value = params.toString();
  return "/admin/audit" + (value ? "?" + value : "");
}

function time(value: Date) {
  return value.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

export default async function AuditPage({ searchParams }: {
  searchParams: Promise<{ action?: string | string[]; result?: string | string[]; cursor?: string | string[] }>;
}) {
  const identity = await adminPageIdentity();
  if (!identity) return null;
  if (identity.role !== "admin") {
    return (
      <>
        <AdminPageHead title="没有访问权限" />
        <AdminEmpty title="此页面需要管理员角色">当前账号是编辑，无法读取审计记录。</AdminEmpty>
      </>
    );
  }

  const params = await searchParams;
  const action = auditActions.includes(String(params.action) as typeof auditActions[number]) ? String(params.action) : "";
  const result = params.result === "success" || params.result === "failure" ? params.result : "";
  const cursorValue = typeof params.cursor === "string" ? params.cursor : null;
  const cursor = decodeAuditCursor(cursorValue);
  const page = cursorValue && !cursor
    ? null
    : await listAudit({ action: action || null, result: result || null, cursor, limit: 25 }).catch(() => null);

  return (
    <>
      <AdminPageHead title="审计日志" subtitle="按时间倒序展示，详情仅列出允许查看的字段。" />
      <form className="admin-filters" method="get" action="/admin/audit">
        <select name="action" defaultValue={action} aria-label="事件类型">
          <option value="">全部事件</option>
          {auditActions.map(value => <option key={value} value={value}>{actionLabels[value] ?? value}</option>)}
        </select>
        <select name="result" defaultValue={result} aria-label="结果">
          <option value="">全部结果</option>
          <option value="success">成功</option>
          <option value="failure">失败</option>
        </select>
        <button type="submit" className="admin-filter-button">筛选</button>
        {action || result ? <Link className="admin-meta" href="/admin/audit">清除条件</Link> : null}
      </form>

      {!page ? (
        <AdminEmpty title="审计暂不可读">游标无效或数据库暂不可用。回到第一页后重试。</AdminEmpty>
      ) : page.items.length === 0 ? (
        <AdminEmpty title="没有匹配的审计记录">初始化管理员或登录后会产生记录。</AdminEmpty>
      ) : (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr><th>时间</th><th>事件</th><th>操作者</th><th>目标</th><th>结果</th><th>原因与摘要</th></tr>
              </thead>
              <tbody>
                {page.items.map(item => (
                  <tr key={item.id}>
                    <td>{time(item.occurredAt)}</td>
                    <td>{Object.hasOwn(actionLabels, item.action) ? actionLabels[item.action] : item.action}</td>
                    <td>{item.actorName ?? "—"}<div className="admin-meta">{item.actorType}</div></td>
                    <td>{item.targetType ?? "—"}{item.targetId ? <div className="admin-meta"><code>{item.targetId}</code></div> : null}</td>
                    <td><AdminBadge dot tone={item.result === "success" ? "success" : "danger"}>
                      {item.result === "success" ? "成功" : "失败"}
                    </AdminBadge></td>
                    <td className="admin-audit-detail">
                      {item.reason && <div>{item.reason}</div>}
                      {Object.keys(item.detail).length ? <details className="admin-disclosure">
                        <summary>查看详情</summary>
                        <dl>{Object.entries(item.detail).map(([key, value]) => <div key={key}>
                          <dt>{auditFieldLabels[key]}</dt>
                          <dd>{typeof value === "boolean" ? value ? "是" : "否" : value}</dd>
                        </div>)}</dl>
                      </details> : !item.reason && <span className="admin-meta">无可展示详情</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="admin-pagination">
            <span>共显示 {page.items.length} 条</span>
            <span>
              {cursorValue ? <Link className="admin-link" href={href(action, result)}>回到第一页</Link> : null}
              {page.nextCursor ? <Link className="admin-link" href={href(action, result, page.nextCursor)}>下一页</Link> : null}
            </span>
          </div>
        </>
      )}
    </>
  );
}
