"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { directoryPageSize, writeDirectoryPage } from "@/lib/directory";
import { Button } from "@/components/ui/button";

export function PluginLoadMore({ cards, initialBatches }: {
  cards: ReactNode[];
  initialBatches: number;
}) {
  const [batches, setBatches] = useState(initialBatches);
  const router = useRouter();
  const grid = useRef<HTMLDivElement>(null);
  const visible = Math.min(cards.length, batches * directoryPageSize);
  return <>
    <div className="directory-grid" ref={grid} id="admin-plugin-grid" onClickCapture={event => {
      const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = new URL(link.href);
      if (target.origin !== window.location.origin || !target.pathname.startsWith("/admin/plugins/") || !target.searchParams.has("return")) return;
      target.searchParams.set("return", window.location.pathname + window.location.search);
      event.preventDefault();
      router.push(target.pathname + target.search + target.hash);
    }}>{cards.slice(0, visible)}</div>
    <div className="directory-load-more">
      <p role="status">已显示 {visible} / {cards.length} 个插件</p>
      {visible < cards.length && <Button variant="outline" aria-controls="admin-plugin-grid" onClick={() => {
        const next = batches + 1;
        const search = writeDirectoryPage(window.location.search, next);
        window.history.replaceState(null, "", window.location.pathname + search + window.location.hash);
        setBatches(next);
        requestAnimationFrame(() => grid.current?.children.item(visible)?.querySelector<HTMLElement>("a[href], button")?.focus({ preventScroll: true }));
      }}>加载更多</Button>}
    </div>
  </>;
}
