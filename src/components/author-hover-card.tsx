"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { DirectoryPlugin } from "@/data/catalog-types";
import { githubRepositoryOwner } from "@/data/plugin-icon-shared";
import { RepositoryOwner } from "./repository-owner";
import { useCatalogPresentation } from "./catalog-presentation";

export function AuthorHoverCard({ plugin }: { plugin: Pick<DirectoryPlugin, "repositoryUrl" | "author"> }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const counts = useCatalogPresentation()?.authorCounts;
  const owner = githubRepositoryOwner(plugin.repositoryUrl);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!owner) return <p>{plugin.author}</p>;
  return <div className="author-peek" ref={root}
    onPointerEnter={event => {
      if (event.pointerType === "mouse") timer.current = setTimeout(() => setOpen(true), 400);
    }}
    onPointerLeave={() => {
      clearTimeout(timer.current);
      if (!root.current?.contains(document.activeElement)) setOpen(false);
    }}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) { clearTimeout(timer.current); setOpen(false); }
    }}>
    <button type="button" ref={trigger} className="author-peek-trigger" aria-expanded={open}
      aria-controls={open ? panelId : undefined} onClick={() => { clearTimeout(timer.current); setOpen(!open); }}>
      {plugin.author}
    </button>
    {open && <div id={panelId} className="author-peek-panel">
      <RepositoryOwner author={plugin.author} repositoryUrl={plugin.repositoryUrl} variant="inline"
        pluginCount={counts?.[owner.toLowerCase()] ?? 0} />
    </div>}
  </div>;
}
