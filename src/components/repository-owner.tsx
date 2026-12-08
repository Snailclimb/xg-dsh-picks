"use client";

import Image from "next/image";
import Link from "next/link";
import { authorHref, showAuthorDirectory } from "@/lib/authors";
import { useState } from "react";
import { useCatalogPresentation } from "./catalog-presentation";
import { githubRepositoryOwner } from "@/data/plugin-icon-shared";

export function RepositoryOwner({ author, repositoryUrl, variant = "panel", pluginCount = 0 }: {
  author: string; repositoryUrl: string; variant?: "panel" | "inline"; pluginCount?: number;
}) {
  const owner = githubRepositoryOwner(repositoryUrl);
  const avatars = useCatalogPresentation()?.avatars;
  const avatar = (owner && avatars?.[owner.toLowerCase()]);
  const [failed, setFailed] = useState<string>();
  const info = (
    <div className="author-info">
      {avatar && failed !== avatar
        ? <Image className="author-avatar" src={avatar} alt="" width={48} height={48} unoptimized onError={() => setFailed(avatar)} />
        : <span className="author-avatar author-avatar-fallback" aria-hidden="true">{(owner ?? author).slice(0, 1).toUpperCase()}</span>}
      <div className="author-meta">
        <span className="author-label">插件作者</span>
        <strong>{author}</strong>
        {owner && <a href={`https://github.com/${owner}`} target="_blank" rel="noopener noreferrer">仓库所有者 @{owner} ↗</a>}
        {owner && showAuthorDirectory(pluginCount) && <Link href={authorHref(owner)} prefetch={false}>查看该作者的全部插件 · {pluginCount}</Link>}
      </div>
    </div>
  );
  if (variant === "inline") return info;
  return <section className="panel author-panel" aria-labelledby="author-title">
    <h2 id="author-title" className="section-title">作者信息</h2>
    {info}
  </section>;
}
