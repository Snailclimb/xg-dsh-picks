"use client";

import Link from "next/link";
import { BrandLogo, BrandName } from "@/components/brand-logo";
import { useLayoutEffect, useRef } from "react";

import PuzzlePlus from "kubai-icons-react/icons/puzzle-plus";
import Menu from "kubai-icons-react/icons/menu";
import { brand } from "@/data/plugins";
import { AccountControl } from "./account/control";
import { FeedbackDialog } from "./submit-feedback";
import { HeaderSearch } from "./header-search";
import { ThemeControl } from "./theme/theme-control";
import { GitHubMark } from "./ui/github-mark";

export function BrandMark() {
  return (
    <a className="brand" href="#top" aria-label={`${brand.name} 首页`}>
      <span className="brand-icon"><BrandLogo /></span>
      <BrandName />
    </a>
  );
}

export function SiteHeader({ query, onSearch }: {
  query: string;
  onSearch: (value: string) => void;
}) {
  const header = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const element = header.current;
    if (!element) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--home-header-height", `${Math.ceil(element.getBoundingClientRect().height)}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--home-header-height");
    };
  }, []);

  return (
    <header className="site-header" ref={header}>
      <div className="container-width header-inner">
        <BrandMark />
        <HeaderSearch query={query} onSearch={onSearch} />
        <div className="header-actions">
          <FeedbackDialog><button type="button" className="header-submit"><PuzzlePlus size={18} variant="color" color="var(--teal-11)" trigger="parent" />提交插件</button></FeedbackDialog>
          <ThemeControl />
          <AccountControl location={{ kind: "home" }} />
          <details className="header-mobile-menu" onKeyDown={event => {
            if (event.key === "Escape" && event.currentTarget.open) {
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }
          }}>
            <summary aria-label="更多操作"><Menu size={18} variant="soft" trigger="parent" aria-hidden="true" /></summary>
            <div className="account-menu-panel">
              <Link href="/submit"><PuzzlePlus size={16} variant="color" color="var(--teal-11)" trigger="parent" aria-hidden="true" />提交插件</Link>
              <a href={brand.repositoryUrl} target="_blank" rel="noopener noreferrer"><GitHubMark size={16} />GitHub 开源仓库</a>
              <Link href="/trending">本周上升榜</Link>
              <Link href="/guide">使用指南</Link>
              <Link href="/support">帮助与隐私</Link>
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}
