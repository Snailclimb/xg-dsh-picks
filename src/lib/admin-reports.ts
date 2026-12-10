export const reportViews = {
  comments: { href: "/admin/reports", label: "评论审核", subtitle: "新评论、回复和编辑后的正文通过审核后才会公开。请优先核对词库提示。" },
  pending: { href: "/admin/reports?tab=reports", label: "待处理举报", subtitle: "同一条评论的举报合并处理。核对原文和回执后，再选择处置方式。" },
  nicknames: { href: "/admin/reports?tab=nicknames", label: "昵称审核", subtitle: "核对新旧昵称，通过后会同步到用户资料和历史评论。" },
  recent: { href: "/admin/reports?recent=1", label: "最近举报", subtitle: "按最近举报时间排序，包含仍有待处理回执的评论。" },
};

export function reportView(tab: unknown, recent: unknown) {
  return tab === "nicknames" ? "nicknames" : recent === "1" ? "recent" : tab === "reports" ? "pending" : "comments";
}
