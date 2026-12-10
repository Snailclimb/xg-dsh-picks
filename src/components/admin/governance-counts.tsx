import Link from "next/link";
import { reportViews } from "@/lib/admin-reports";
import { governanceCounts } from "@/server/admin/governance";

export async function SidebarCount({ queue }: { queue: "feedback" | "reports" }) {
  const counts = await governanceCounts();
  if (!counts) return null;
  const count = queue === "feedback" ? counts.feedback : counts.comments + counts.pending + counts.nicknames;
  return count > 0 ? <span className="admin-count" aria-label={count + " 项待办"}>{count}</span> : null;
}

const queues = [
  { key: "comments", href: reportViews.comments.href, label: "待审评论" },
  { key: "pending", href: reportViews.pending.href, label: "待处理举报组" },
  { key: "nicknames", href: reportViews.nicknames.href, label: "待审昵称" },
  { key: "feedback", href: "/admin/feedback", label: "待处理反馈" },
] as const;

export async function GovernanceOverview() {
  const counts = await governanceCounts();
  return <section className="admin-card admin-governance">
    <h2 className="admin-card-title">社区待办</h2>
    <div className="admin-todos">
      {queues.map(({ key, href, label }) => <Link key={key} href={href}>
        <span>{label}</span>
        <strong data-pending={Boolean(counts?.[key])}>{counts?.[key] ?? "暂不可用"}</strong>
        <span aria-hidden="true">→</span>
      </Link>)}
    </div>
  </section>;
}
