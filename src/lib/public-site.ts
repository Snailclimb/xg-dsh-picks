import type { Metadata } from "next";

export function indexableOrigin() {
  if (process.env.NODE_ENV !== "production" || process.env.PUBLIC_INDEXING_ENABLED !== "1") return undefined;
  try {
    const url = new URL(process.env.PUBLIC_SITE_ORIGIN?.trim() ?? "");
    const labels = url.hostname.split(".");
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
        labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1) ?? "") ||
        labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        /(?:^|\.)(localhost|local|invalid|test|example|example\.(com|net|org))$/.test(url.hostname)) return undefined;
    return url.origin;
  } catch { return undefined; }
}

export function publicMetadata(path: string): Metadata {
  const origin = indexableOrigin();
  return origin ? { alternates: { canonical: new URL(path, origin) }, robots: { index: true, follow: true } } : {};
}

export const harnessGuide = {
  title: "DeepSeek Harness 详解：和其他 Coding Agent 的区别、使用技巧与工作原理",
  url: "https://javaguide.cn/ai-coding/practices/deepseek-harness-guide.html",
} as const;
