import { z } from "zod";
import { feedbackKinds, feedbackQueueStatuses } from "../../lib/admin-feedback";
import { readCursor } from "../community/validation";
import { AdminError } from "./http";

const filters = z.strictObject({
  status: z.enum(feedbackQueueStatuses).optional(),
  kind: z.enum(feedbackKinds).optional(),
  contributor: z.uuid().optional(),
  cursor: z.string().optional(),
});

export function parseFeedbackFilters(input: URLSearchParams | Record<string, string | string[] | undefined>, allowContributor: boolean) {
  const params = input instanceof URLSearchParams ? Object.fromEntries(input) : input;
  if (params.contributor !== undefined && !allowContributor) throw new AdminError(403, "FORBIDDEN");
  if (input instanceof URLSearchParams && input.size !== Object.keys(params).length) throw new AdminError(422, "VALIDATION_FAILED");
  const parsed = filters.parse(params);
  try {
    return { filters: parsed, cursor: readCursor(parsed.cursor ?? null) };
  } catch { throw new AdminError(422, "INVALID_CURSOR"); }
}
