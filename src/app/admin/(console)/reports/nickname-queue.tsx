import Link from "next/link";
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { AdminBadge } from "@/components/admin/primitives";
import { AdminEmpty } from "@/components/admin/chrome";
import { PendingReviewActions } from "@/components/admin/contribution-review";
import { siteUserName } from "@/server/admin/display-name";
import { adminDatabase } from "@/server/admin/db";
import { user } from "@/server/community/auth-schema";
import { matchesNicknameTerms } from "@/server/community/nickname-policy";
import { defaultWechatProfile } from "@/server/community/wechat-profile";

export async function NicknameQueue({ after, isAdmin }: { after?: string | string[]; isAdmin: boolean }) {
  const cursor = z.uuid().safeParse(after);
  const size = 24;
  const rows = await adminDatabase().select({
    id: user.id, current: siteUserName, candidate: user.requestedNickname, request: user.nicknameRequestId,
  }).from(user).where(and(eq(user.status, "active"), isNotNull(user.nicknameRequestId), cursor.success ? gt(user.nicknameRequestId, cursor.data) : undefined))
    .orderBy(asc(user.nicknameRequestId)).limit(size + 1);
  return <>
    {!rows.length && <AdminEmpty title="暂无待审核昵称">当前列表为空。</AdminEmpty>}
    <div className="admin-nick-grid">
      {rows.slice(0, size).map(row => {
        const risk = matchesNicknameTerms(row.candidate!);
        return <section key={row.request} className="admin-card admin-review" data-risk={risk} tabIndex={-1}>
          <div className="admin-review-head">
            {risk ? <AdminBadge tone="warning" dot>命中昵称词库，请核对</AdminBadge> : <span className="admin-meta">昵称变更</span>}
            {isAdmin && <Link className="admin-link" href={"/admin/users/site/" + row.id}>查看用户</Link>}
          </div>
          <div className="admin-nick-diff">
            <div><span className="admin-meta">当前昵称</span><del>{row.current === "公众号用户" ? defaultWechatProfile(row.id).name : row.current}</del></div>
            <span aria-hidden="true">→</span>
            <div><span className="admin-meta">申请昵称</span><strong>{row.candidate}</strong></div>
          </div>
          <PendingReviewActions id={row.request!} />
        </section>;
      })}
    </div>
    {rows.length > size && <Link className="admin-link" href={"/admin/reports?tab=nicknames&after=" + rows[size - 1].request}>下一页</Link>}
  </>;
}
