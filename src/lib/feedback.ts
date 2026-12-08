import { reportLabels } from "./community";

export const feedbackFields = {
  repositoryUrl: { label: "GitHub 仓库名称", max: 500 },
  summary: { label: "推荐理由（选填）", max: 400 },
  subpath: { label: "仓库内路径（选填）", max: 500 },
  npmPackage: { label: "npm 包名（选填）", max: 214 },
  issue: { label: "纠错内容、问题或使用经验", max: 800 },
  evidence: { label: "参考资料或验证依据", max: 1200 },
} as const;
export type FeedbackField = keyof typeof feedbackFields;
export const requestTopics = { help: "站点求助", data: "个人数据处理", delete_account: "删除账号" } as const;
export const feedbackStatuses = { pending: "待处理", resolved: "已处理", rejected: "未采纳或未受理" } as const;
export type FeedbackInput =
  | { kind: "support"; topic: keyof typeof requestTopics; issue: string }
  | { kind: "submission"; repositoryUrl: string; summary: string; subpath: string; npmPackage: string | null; evidence: string }
  | { kind: "correction"; pluginId: string; issue: string; evidence: string };

export function feedbackHref(pluginId?: string, resume?: string) {
  const query = new URLSearchParams();
  if (pluginId) {
    query.set("type", "correction");
    query.set("plugin", pluginId);
  }
  if (resume) query.set("resume", resume);
  return "/submit" + (query.size ? "?" + query : "");
}

export const reportResults = { hidden: "已隐藏评论", dismissed: "已审查，未改变评论状态", removed: "评论已删除" } as const;
export const reportReasons = reportLabels;

export function validFeedbackText(value: string, min = 1) {
  return value.length >= min && !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\p{Cs}]/u.test(value);
}
