import { createHash } from "node:crypto";
import type { z } from "zod";
import type { directoryGroups } from "./schema";
import legacy from "./legacy-group-decisions.json";

type Group = z.infer<typeof directoryGroups>[number];

export function groupDecisionFingerprint(group: Group) {
  return createHash("sha256").update(JSON.stringify([
    group.id, group.name, group.kind, group.parentPluginId ?? null,
    [...group.memberIds].sort(), [...(group.standaloneIds ?? [])].sort(),
    [...group.sources].sort(), group.reason,
  ])).digest("hex");
}

/** Existing decisions are grandfathered only while unchanged, never by repository alone. */
export function checkPublicationGranularity(groups: readonly Group[]) {
  for (const group of groups) {
    if (!group.publicationMode) {
      if ((legacy as Record<string, string>)[group.id] === groupDecisionFingerprint(group)) continue;
      throw new Error(`分组 ${group.id} 未确认收录粒度：请选择统一套件或独立插件，并填写安装依据`);
    }
    if (!group.installationEvidence?.trim()) {
      throw new Error(`分组 ${group.id} 缺少安装依据：说明统一安装入口，或每项可独立安装使用的证据`);
    }
    if (group.publicationMode === "suite" && (group.kind !== "suite" || !group.parentPluginId)) {
      throw new Error(`分组 ${group.id} 统一套件必须指定已发布的主插件，不能将多个子包直接作为独立收录`);
    }
  }
}
