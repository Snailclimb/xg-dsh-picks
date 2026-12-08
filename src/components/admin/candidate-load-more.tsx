"use client";

import { useEffect, useRef, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function CandidateLoadMore({ children, count, total, nextHref }: {
  children: ReactNode;
  count: number;
  total?: number;
  nextHref: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const grid = useRef<HTMLDivElement>(null);
  const focusIndex = useRef<number | null>(null);

  useEffect(() => {
    if (pending || focusIndex.current === null) return;
    grid.current?.querySelector(".admin-catalog-grid")?.children.item(focusIndex.current)
      ?.querySelector<HTMLElement>("a[href], summary")?.focus({ preventScroll: true });
    focusIndex.current = null;
  }, [count, pending]);

  return <>
    <div ref={grid} id="admin-candidate-grid" aria-busy={pending || undefined}>{children}</div>
    <div className="directory-load-more">
      <p role="status">已显示 {count}{total === undefined ? "" : ` / ${total}`} 个候选</p>
      {nextHref && <Button variant="outline" disabled={pending} waiting={pending}
        aria-controls="admin-candidate-grid" onClick={() => {
          focusIndex.current = count;
          startTransition(() => router.push(nextHref, { scroll: false }));
        }}>加载更多</Button>}
    </div>
  </>;
}
