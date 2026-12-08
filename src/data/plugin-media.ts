export function imageDirectory(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !url.pathname.endsWith("/") || !/^\/(?:[a-zA-Z0-9._~-]+\/)*$/.test(url.pathname)) {
    throw new Error("NEXT_PUBLIC_PLUGIN_IMAGE_BASE must be an HTTPS directory URL ending in /");
  }
  return url.href;
}

export const pluginIntroImageBase = imageDirectory(process.env.NEXT_PUBLIC_PLUGIN_IMAGE_BASE || "https://media.example.invalid/plugin-intros/");

export type PluginMedia = {
  path: string;
  thumbnail: string;
  width: number;
  height: number;
  type: "功能示意";
  sourceUrl: string;
  rights: "本站自制";
  checkedAt: string;
  version: null;
  alt: string;
  caption: string;
};

function illustration(file: string, sourceUrl: string, alt: string, caption: string): PluginMedia {
  return {
    path: "/plugin-media/" + file + ".webp",
    thumbnail: "/plugin-media/" + file + "-thumb.webp",
    width: 960, height: 540, type: "功能示意", sourceUrl, rights: "本站自制",
    checkedAt: "2026-11-14", version: null, alt, caption,
  };
}

const illustrations: Record<string, PluginMedia> = {
  "featherhunter-dsh-prompt": illustration("prompt", "https://github.com/FeatherHunter/dsh-prompt", "选择提示词模板并插入对话的窗口示意", "选择常用模板并插入对话。"),
  "vncn-tvx-dsh-zotero": illustration("zotero", "https://github.com/Vncntvx/dsh-zotero", "查找文献、打开阅读笔记并导出引用的窗口示意", "从文献库检索资料与导出引用。"),
  "tencent-browserskill-dsh": illustration("browser", "https://github.com/Tencent/BrowserSkill", "填写网页表单字段的窗口示意", "网页表单操作。"),

  "dream-num-dsh-univer-office": illustration("office", "https://github.com/dream-num/dsh-univer-office", "预览文件列表并打开文档编辑的窗口示意", "打开并编辑文档。"),
  "huanlin-dsh-mineru": illustration("mineru", "https://github.com/HuanLinOTO/dsh-plugin-mineru", "选择 PDF 并提取结构化内容的窗口示意", "选择文件并转换为结构化内容。"),
};

export function pluginMedia(id: string): PluginMedia | undefined {
  return Object.hasOwn(illustrations, id) ? illustrations[id] : undefined;
}
