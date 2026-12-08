"use client";

import Link from "next/link";
import { useMemo, useSyncExternalStore } from "react";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import type { Plugin } from "@/data/catalog-types";
import { pluginHref } from "@/lib/plugin-links";
import { PluginIcon } from "./plugin-icon";

type Recommendation = Pick<Plugin, "id" | "name" | "author" | "repositoryUrl" | "summary" | "featured">;
const cardCount = 4;

function createRotation(key: string, initial: number, poolSize: number, slots: number) {
  let offset = initial;
  let started = false;

  return {
    getInitialOffset: () => initial,
    getOffset: () => offset,
    subscribe(onChange: () => void) {
      // Advance on the first subscription, even when React resubscribes.
      if (!started && poolSize > slots) {
        started = true;
        try {
          const saved = sessionStorage.getItem(key);
          const next = saved === null ? initial : Number(saved);
          if (Number.isSafeInteger(next) && next >= 0) offset = next % poolSize;
          sessionStorage.setItem(key, String((offset + slots) % poolSize));
        } catch {
          // The initial selection also works with storage disabled.
        }
        onChange();
      }
      return () => {};
    },
  };
}

export function CategoryRecommendations({ category, pluginId, candidates, directorySearch }: {
  category: string;
  pluginId: string;
  candidates: readonly Recommendation[];
  directorySearch: string;
}) {
  const featured = candidates.filter(plugin => plugin.featured);
  const featuredOnly = featured.length >= cardCount;
  const pinned = featuredOnly ? [] : featured;
  const pool = featuredOnly ? featured : candidates.filter(plugin => !plugin.featured);
  const slots = Math.min(cardCount - pinned.length, pool.length);
  const key = `dsh-picks:category-recommendations:${category}:${featuredOnly ? "featured" : "regular"}`;
  const seed = Array.from(pluginId).reduce((value, char) => (Math.imul(value, 31) + char.charCodeAt(0)) >>> 0, 0);
  const initial = pool.length > slots ? seed % pool.length : 0;
  const rotation = useMemo(() => createRotation(key, initial, pool.length, slots), [key, initial, pool.length, slots]);
  const offset = useSyncExternalStore(rotation.subscribe, rotation.getOffset, rotation.getInitialOffset);
  const cards = [...pinned, ...Array.from({ length: slots }, (_, index) => pool[(offset + index) % pool.length])];

  return <section className="panel" aria-labelledby="category-related-title">
    <h2 id="category-related-title" className="section-title">同分类推荐</h2>
    <ul className="related-card-grid">{cards.map(plugin => <li key={plugin.id}>
      <article className="directory-row" data-category={category}>
        <div className="plugin-top">
          <PluginIcon id={plugin.id} category={category} repositoryUrl={plugin.repositoryUrl} />
          <div className="plugin-name">
            <h3><Link href={pluginHref(plugin.id, directorySearch)} prefetch={false}>{plugin.name}</Link></h3>
            <p>{plugin.author}</p>
          </div>
          <ArrowRight className="related-card-arrow" size={16} variant="soft" trigger="none" aria-hidden="true" />
        </div>
        <div className="directory-row-copy"><p>{plugin.summary}</p></div>
      </article>
    </li>)}</ul>
  </section>;
}
