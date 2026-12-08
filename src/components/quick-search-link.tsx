"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Search from "kubai-icons-react/icons/search";
import { cleanQuery, maxQueryLength } from "@/lib/filters";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";

export function QuickSearchTrigger() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [role='dialog']"))) return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = cleanQuery(query);
    setOpen(false);
    router.push(cleaned ? `/?q=${encodeURIComponent(cleaned)}#plugins` : "/#plugins");
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="header-quick-search" aria-label="搜索插件" aria-keyshortcuts="/">
          <Search size={18} variant="color" color="var(--accent)" trigger="parent" aria-hidden="true" />
          <span className="header-quick-search-label">搜索</span>
        </Button>
      </DialogTrigger>
      <DialogContent onOpenAutoFocus={(event) => {
        event.preventDefault();
        inputRef.current?.focus();
      }}>
        <DialogTitle>搜索插件</DialogTitle>
        <DialogDescription className="sr-only">输入插件名称、用途或作者，跳转到目录查看匹配结果。</DialogDescription>
        <form role="search" className="quick-search-form" onSubmit={submit}>
          <Input
            ref={inputRef}
            name="q"
            autoComplete="off"
            enterKeyHint="search"
            maxLength={maxQueryLength}
            placeholder="搜索插件、用途或作者"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <Button type="submit">搜索</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
