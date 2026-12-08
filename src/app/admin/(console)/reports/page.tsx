import Link from "next/link";
import { AdminPageHead } from "@/components/admin/chrome";
import { ModerationQueue } from "@/components/admin/moderation-queue";
import { adminPageIdentity } from "@/server/admin/page";
import { moderationPage } from "@/server/admin/moderation-queue";

export default async function ReportsPage({ searchParams }: PageProps<"/admin/reports">) {
  if (!await adminPageIdentity()) return null;
  const params = await searchParams;
  const mode = params.recent === "1" ? "recent" : params.tab === "reports" ? "pending" : "comments";
  return <>
    <AdminPageHead title={mode === "comments" ? "评论审核" : "评论举报"} subtitle={mode === "comments" ?
      "新评论、回复和编辑后的正文通过审核后才会公开。" : "核对原文与举报原因。处理后，举报人可在帮助与反馈页查看结果。"} />
    <p className="admin-meta"><Link className="admin-link" href="/admin/reports">评论审核</Link>{" · "}
      <Link className="admin-link" href="/admin/reports?tab=reports">待处理举报</Link>{" · "}
      <Link className="admin-link" href="/admin/reports?recent=1">最近举报</Link></p>
    <ModerationQueue mode={mode} initial={await moderationPage(mode, null)} />
  </>;
}
