import type { Plugin } from "@/data/catalog-types";

const reasons: Readonly<Record<string, string>> = {
  "featherhunter-dsh-prompt": "适合经常重复使用同一套提示词的用户。把模板存好后，可以直接插入当前对话，省去在不同文档间查找和复制。",
  "vncn-tvx-dsh-zotero": "适合已用 Zotero 管理论文的读者。检索文献、查看笔记和导出引用可以在同一段研究流程里完成。",
  "tencent-browserskill-dsh": "适合需要在对话中完成跨页面操作的用户。点击、填表和截图都能纳入同一次工作，便于查看操作结果。",
};

export function editorialPickReason(plugin: Pick<Plugin, "id" | "featured">) {
  return plugin.featured && Object.hasOwn(reasons, plugin.id) ? reasons[plugin.id] : undefined;
}
