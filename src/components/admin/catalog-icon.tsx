"use client";

import { useState } from "react";
import { availableIconImage, fallbackIcon, githubRepositoryOwner, resolveIconFor, type PluginIconKey } from "@/data/plugin-icon-shared";
import { useCatalogPresentation } from "../catalog-presentation";
import { AdminIcon } from "./admin-icon";

// Keep the directory's logo → author avatar → symbol fallback under the admin CSP.
export function AdminCatalogIcon({ id, category, repositoryUrl, avatarSrc, override }: {
  id: string; category: string; repositoryUrl?: string; avatarSrc?: string;
  override?: { kind: "icon"; key: PluginIconKey } | { kind: "logo"; src: string };
}) {
  const presentation = useCatalogPresentation();
  const [failed, setFailed] = useState<string[]>([]);
  const resolved = presentation && resolveIconFor({ id, category }, presentation.icons);
  const logo = override?.kind === "logo" ? override.src : !override && resolved?.kind === "logo" ? resolved.logo.path : undefined;
  const owner = githubRepositoryOwner(repositoryUrl)?.toLowerCase();
  const avatar = avatarSrc || (owner && presentation?.avatars?.[owner]);
  const source = availableIconImage(logo, avatar, failed);
  if (source) return <span className="plugin-icon" data-category={category} data-logo="true" data-size="card" aria-hidden="true">
    {/* eslint-disable-next-line @next/next/no-img-element -- next/image emits an inline style, disallowed in the console. */}
    <img src={source} alt="" width={128} height={128} loading="lazy" referrerPolicy="no-referrer"
      onError={() => setFailed(previous => [...previous, source])} />
  </span>;
  const key = override?.kind === "icon" ? override.key : resolved?.kind === "icon" ? resolved.key
    : presentation?.icons.iconByPlugin[id] ?? fallbackIcon(category);
  return <AdminIcon iconKey={key} />;
}
