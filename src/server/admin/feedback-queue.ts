import { requestTopics } from "../../lib/feedback";
import { z } from "zod";
import { readOptionalPublicCatalog } from "../catalog/public-runtime";
import { readCursor } from "../community/validation";
import { listFeedbackQueue, feedbackQueueStatuses } from "./contributions";
import { AdminError } from "./http";

export async function feedbackPage(params: { status?: string; cursor?: string; contributor?: string }) {
  const contributor = params.contributor && z.uuid().parse(params.contributor);
  const status = contributor ? "resolved" : z.enum(feedbackQueueStatuses).parse(params.status ?? "pending");
  let cursor;
  try { cursor = readCursor(params.cursor ?? null); }
  catch { throw new AdminError(422, "INVALID_CURSOR"); }
  const { items, nextCursor } = await listFeedbackQueue(status, cursor, contributor);
  const catalog = items.some(({ input }) => input.kind !== "support" && input.kind !== "submission")
    ? await readOptionalPublicCatalog() : null;
  return { status, contributor, nextCursor, items: items.map(({ id, input, createdAt, accepted }) => ({
    id, kind: input.kind, accepted: Boolean(accepted), createdAt: createdAt.toISOString(),
    sourceLabel: input.kind === "support" ? requestTopics[input.topic] : input.kind === "submission" ? "插件投稿" : "插件反馈",
    subject: input.kind === "submission" ? input.repositoryUrl : input.kind === "support" ? "查看申请" : catalog?.publicPlugin(input.pluginId)?.name ?? input.pluginId,
  })) };
}
