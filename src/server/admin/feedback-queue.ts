import { requestTopics } from "../../lib/feedback";
import { feedbackPath, feedbackSearch, kindLabels } from "../../lib/admin-feedback";
import { readOptionalPublicCatalog } from "../catalog/public-runtime";
import { listFeedbackQueue } from "./contributions";
import { parseFeedbackFilters } from "./feedback-params";
import type { AdminIdentity } from "./auth";

export async function feedbackPage(params: Parameters<typeof parseFeedbackFilters>[0], role: AdminIdentity["role"]) {
  const { filters, cursor } = parseFeedbackFilters(params, role === "admin");
  const { contributor, kind } = filters;
  const status = contributor ? "resolved" : filters.status ?? "pending";
  const { items, nextCursor } = await listFeedbackQueue(status, cursor, contributor, kind);
  const catalog = items.some(({ kind }) => kind === "correction")
    ? await readOptionalPublicCatalog() : null;
  return {
    status, kind, nextCursor, search: feedbackSearch(filters), returnPath: feedbackPath(filters),
    ...(contributor && role === "admin" && { contributor, contributorHref: "/admin/users/site/" + contributor }),
    items: items.map(({ id, kind, name, topic, repositoryUrl, pluginId, createdAt, accepted }) => ({
      id, kind, name, accepted: Boolean(accepted), createdAt: createdAt.toISOString(),
      sourceLabel: kind === "support" ? requestTopics[topic] : kindLabels[kind],
      subject: kind === "submission" ? repositoryUrl : kind === "support" ? "查看申请" : catalog?.publicPlugin(pluginId!)?.name ?? pluginId!,
    })),
  };
}
