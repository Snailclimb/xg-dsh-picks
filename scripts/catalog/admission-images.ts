import { posix } from "node:path";
import { relativePath } from "../data/schema";

type AuthorDocument = { path: string; text: string };
export type ImageCandidate = { url: string; label: string; document: string };

function references(markdown: string) {
  const refs: { link: string; label: string }[] = [];
  for (const m of markdown.matchAll(/!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?|<img\b[^>]*>/gi)) {
    if (m[2]) refs.push({ link: m[2], label: m[1] });
    else {
      const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[0]);
      if (src) refs.push({ link: src[1], label: /\balt\s*=\s*["']([^"']*)["']/i.exec(m[0])?.[1] || "" });
    }
  }
  return refs;
}

function pinnedImage(link: string, slug: string, sha: string, doc: string, branch: string) {
  const base = new URL("https://raw.githubusercontent.com/" + slug + "/" + sha + "/");
  const url = link.startsWith("/") && !link.startsWith("//") ? new URL(link.slice(1), base) : new URL(link, new URL(doc, base));
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error("不支持的代表图来源");
  if (url.origin === "https://github.com" && /^\/user-attachments\/assets\/[a-f0-9-]{36}$/i.test(url.pathname)) {
    url.search = "";
    url.hash = "";
    return url;
  }
  const parts = url.pathname.slice(1).split("/");
  if (url.hostname === "github.com" && ["raw", "blob"].includes(parts[2])) parts.splice(2, 1);
  else if (url.hostname !== "raw.githubusercontent.com") throw new Error("代表图需能固定到作者仓库提交");
  if (parts.slice(0, 2).join("/").toLowerCase() !== slug.toLowerCase() || ![sha, branch].includes(parts[2]))
    throw new Error("代表图不属于当前作者仓库或已核对版本");
  const file = relativePath.parse(parts.slice(3).map(decodeURIComponent).join("/"));
  if (!file) throw new Error("代表图文件路径为空");
  return new URL(file.split("/").map(encodeURIComponent).join("/"), base);
}

/** Only an explicitly named logo in this install unit's own README is safe to choose automatically. */
export function readmeLogo(doc: AuthorDocument | null, slug: string, sha: string, branch: string, subpath: string, names: string[]) {
  if (!doc || posix.dirname(doc.path) !== (subpath || ".")) return;
  const normalize = (label: string) => label.toLowerCase().replace(/[\s._/-]+/g, "");
  const products = new Set(names.filter(Boolean).map(normalize).filter(Boolean));
  for (const { label, link } of references(doc.text)) {
    const normalized = normalize(label);
    const product = normalized.replace(/^(?:logo|icon|标志|图标)|(?:logo|icon|标志|图标)$/g, "");
    if (product === normalized || !products.has(product)) continue;
    let url: URL;
    try { url = pinnedImage(link, slug, sha, doc.path, branch); } catch { continue; }
    if (url.hostname !== "raw.githubusercontent.com") continue;
    const path = url.pathname.split("/").slice(4).map(decodeURIComponent).join("/");
    if ((!subpath || path.startsWith(subpath + "/")) && /\.(svg|png|webp|jpe?g)$/i.test(path))
      return { path, basis: "作者在该安装单元的 README 中将此图标注为 " + label.slice(0, 150) + "。" };
  }
}

export function authorImage(link: string, readme: string, slug: string, sha: string, doc: string, branch: string) {
  if (!references(readme).some(ref => ref.link === link)) throw new Error("代表图缺少 README 出处");
  return pinnedImage(link, slug, sha, doc, branch);
}

export function imageCandidates({ doc, rootDoc, canonical, sha, branch, subpath }: {
  doc: AuthorDocument; rootDoc: AuthorDocument | null; canonical: string; sha: string; branch: string; subpath: string;
}): ImageCandidate[] {
  const unit = posix.basename(subpath).replace(/^(?:dsh|deepseek-harness)[-_]/i, "").toLowerCase();
  const adapter = /^(?:dsh|deepseek-harness)$/i.test(unit);
  const project = canonical.split("/")[1].toLowerCase();
  const documentUrl = (path: string) => "https://github.com/" + canonical + "/blob/" + sha + "/" + path.split("/").map(encodeURIComponent).join("/");
  const candidates = new Map<string, ImageCandidate>();
  for (const page of [doc, rootDoc]) {
    if (!page) continue;
    for (const { link, label } of references(page.text)) {
      if (/(?:^|[/_. -])(?:logo|favicon|avatar)(?:$|[/_. -])|文字摘录|原文摘录|badge|shields\.io|star.history|donat|sponsor|收款|打赏|赞助|二维码|qr[-_]?code/i.test(link + " " + label)) continue;
      const description = (link + " " + label).toLowerCase().replace(/[^a-z0-9]+/g, "-");
      if (page !== doc && !(unit && ("-" + description + "-").includes("-" + (adapter ? project : unit) + "-"))) continue;
      let image: URL;
      try { image = pinnedImage(link, canonical, sha, page.path, branch); } catch { continue; }
      if (!/\.(?:png|jpe?g|webp|gif)$/i.test(image.pathname) && image.origin !== "https://github.com") continue;
      if (!candidates.has(image.href)) candidates.set(image.href, { url: image.href, label: label || posix.basename(link), document: documentUrl(page.path) });
    }
  }
  return [...candidates.values()];
}
