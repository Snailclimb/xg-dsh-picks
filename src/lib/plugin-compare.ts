import type { Plugin } from "../data/catalog-types";

export const compareLimit = 3;
export function compareHref(ids: readonly string[], differences = false, directorySearch?: string) {
  const query = new URLSearchParams(ids.map(id => ["id", id]));
  if (directorySearch !== undefined) query.set("from", directorySearch);
  if (differences) query.set("diff", "1");
  return "/compare?" + query.toString();
}

const channelMention = /微信|WeChat|飞书|Feishu|Lark|Telegram|钉钉|Discord|Slack|\bQQ\b/iu;
function channelEvidence(plugin: Plugin) {
  const summary = plugin.shortDescription || plugin.summary;
  const sentences = [plugin.limitations, plugin.platforms, ...plugin.summary.split(/[。！？\n]/u)];
  const restriction = sentences.flatMap(sentence => sentence.split(/[；;]/u))
    .find(clause => channelMention.test(clause) && /仅|只支持|限于|不支持|私聊|群聊/u.test(clause));
  const description = channelMention.test(summary) ? summary : sentences.find(sentence => channelMention.test(sentence));
  return [...new Set([description, restriction].filter(Boolean))].join("\n");
}

export function comparisonRows(plugins: Plugin[]) {
  const fields: [string, (plugin: Plugin) => string][] = [
    ["插件用途", plugin => plugin.shortDescription || plugin.summary],
    ["运行入口", plugin => plugin.platforms],
    ["安装要求", plugin => plugin.requirements],
    ["使用限制", plugin => plugin.limitations],
    ["安装命令", plugin => plugin.install?.command ?? ""],
    ["服务与费用", plugin => plugin.cost],
    ["接入渠道说明", channelEvidence],
  ];
  const rows = fields.map(([label, read]) => ({ label, values: plugins.map(plugin => read(plugin).trim() || "待确认") }));
  const known = rows.filter(row => row.values.some(value => value !== "待确认"));
  const unknown = rows.filter(row => row.values.every(value => value === "待确认"));
  return [...known, ...unknown];
}
