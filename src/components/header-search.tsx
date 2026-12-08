"use client";

import { useEffect, useRef, useState } from "react";
import CircleX from "kubai-icons-react/icons/circle-x";
import Search from "kubai-icons-react/icons/search";
import { cleanQuery, maxQueryLength } from "@/lib/filters";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function HeaderSearch({ query, onSearch }: { query: string; onSearch: (value: string) => void }) {
  const [draft, setDraft] = useState(query);
  const [syncedQuery, setSyncedQuery] = useState(query);
  if (syncedQuery !== query) {
    setSyncedQuery(query);
    setDraft(query);
  }
  const composing = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [role='dialog']"))) return;
      event.preventDefault();
      input.current?.focus();
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  return <form role="search" className="header-search" data-kubai-trigger onSubmit={(event) => {
    event.preventDefault();
    if (composing.current) return;
    const cleaned = cleanQuery(draft);
    setDraft(cleaned);
    onSearch(cleaned);
  }}>
    <label htmlFor="plugin-search" className="sr-only">搜索插件、用途或作者</label>
    <Search variant="color" size={20} trigger="parent" className="header-search-icon" />
    <Input
      ref={input}
      id="plugin-search"
      className="header-search-input"
      name="q"
      autoComplete="off"
      enterKeyHint="search"
      aria-keyshortcuts="/"
      maxLength={maxQueryLength}
      placeholder="搜索插件、用途或作者"
      value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) {
          event.preventDefault();
        }
      }}
    />
    {draft ? (
      <Button size="icon" variant="ghost" className="search-clear" aria-label={query ? "清空搜索关键词" : "清空输入框"} data-kubai-trigger onClick={() => {
        setDraft("");
        if (query) onSearch("");
        input.current?.focus();
      }}>
        <CircleX variant="soft" size={15} trigger="parent" />
      </Button>
    ) : <kbd className="search-shortcut" aria-hidden="true">/</kbd>}
    <Button type="submit" className="header-search-submit">搜索</Button>
  </form>;
}
