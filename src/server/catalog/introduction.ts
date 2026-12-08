import { z } from "zod";
import { editorialContent, editorialRecord, type Editorial } from "../../../scripts/data/schema";
import { pluginIntroImageBase } from "../../data/plugin-media";
import { AdminError } from "../admin/http";
import { canonicalJson } from "../preview-version";
import type { PluginRevisionRow } from "./projection";
import type { PluginIconConfig } from "./schema";
import { mergeDraftFields } from "./validation";

export const introductionFields = z.strictObject({
  summary: editorialContent.shape.summary,
  shortDescription: editorialContent.shape.shortDescription.nullable(),
  introImageUrl: editorialContent.shape.introImageUrl.nullable(),
});
export type IntroductionFields = z.infer<typeof introductionFields>;

export function editPublishedIntroduction(entry: Editorial | undefined, fields: IntroductionFields) {
  if (entry?.publicationStatus !== "published") throw new AdminError(409, "NOT_RELEASED");
  if (fields.introImageUrl && !fields.introImageUrl.startsWith(pluginIntroImageBase + entry.id + ".")) {
    throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "introImageUrl", message: "代表图文件名须使用当前插件 ID" }]);
  }
  return editorialRecord.parse(mergeDraftFields(entry, fields));
}

function equal(a: unknown, b: unknown) {
  return JSON.stringify(canonicalJson(a)) === JSON.stringify(canonicalJson(b));
}

/** A draft containing only the now-public introduction no longer needs publishing. */
export function updateIntroductionDraft(draft: PluginRevisionRow, published: Editorial, icon: PluginIconConfig, fields: IntroductionFields) {
  const merged = mergeDraftFields(draft.fields, fields);
  const { id, candidateId, mapping, publicationStatus, verification, ...publicFields } = published;
  void id;
  void publicationStatus;
  void verification;
  const unchanged = draft.intent === "publish" && !draft.sourceReviewId &&
    (draft.sourceCandidateId ?? candidateId) === candidateId &&
    equal(merged, publicFields) && equal(draft.mapping, mapping) && equal(draft.icon, icon);
  return { fields: merged, unchanged };
}
