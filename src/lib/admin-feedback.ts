export const feedbackQueueStatuses = ["pending", "resolved", "rejected"] as const;
export const feedbackKinds = ["submission", "correction", "support"] as const;
export const kindLabels = { submission: "插件投稿", correction: "资料反馈", support: "站点求助" };

export type FeedbackFilters = {
  status?: typeof feedbackQueueStatuses[number];
  kind?: typeof feedbackKinds[number];
  contributor?: string;
  cursor?: string | null;
};

export function feedbackSearch({ status, kind, contributor, cursor }: FeedbackFilters) {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (kind) params.set("kind", kind);
  if (contributor) params.set("contributor", contributor);
  if (cursor) params.set("cursor", cursor);
  return params.toString();
}

export function feedbackPath(filters: FeedbackFilters) {
  const search = feedbackSearch(filters);
  return "/admin/feedback" + (search ? "?" + search : "");
}
