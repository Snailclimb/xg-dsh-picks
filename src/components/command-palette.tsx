"use client";

import {
  createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import BookOpen from "kubai-icons-react/icons/book-open";
import CircleHelp from "kubai-icons-react/icons/circle-help";
import Columns from "kubai-icons-react/icons/columns";
import ListView from "kubai-icons-react/icons/list-view";
import Home from "kubai-icons-react/icons/home";
import Search from "kubai-icons-react/icons/search";
import TrendingUp from "kubai-icons-react/icons/trending-up";
import { CatalogPresentation } from "./catalog-presentation";
import { PluginIcon } from "./plugin-icon";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import {
  buildCommandGroups, directorySearchHref, flattenCommandGroups,
  type CommandItem, type CommandPageIcon, type CommandPaletteData,
} from "@/lib/command-palette";
import {
  clearRecentPluginIds, readRecentPluginIds, recordRecentPlugin,
} from "@/lib/recent-plugins";
import "./command-palette.css";

export const recentPluginsChangeEvent = "dsh-picks:recent-plugins-change";
const quickSearchKeywords = ["MCP", "记忆", "浏览器", "Git", "代码审查", "PDF"] as const;

type DirectorySource = CommandPaletteData | "pending" | undefined;
const CommandDirectory = createContext<((source: DirectorySource) => void) | null>(null);

/** Wait for the homepage's validation. A missing source enables the standalone request. */
export function useCommandDirectory(directory: DirectorySource) {
  const register = useContext(CommandDirectory);
  useEffect(() => {
    if (!register) return;
    register(directory);
    return () => register(undefined);
  }, [directory, register]);
}

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isComposing(event: KeyboardEvent | ReactKeyboardEvent) {
  return event.keyCode === 229 || ("nativeEvent" in event ? event.nativeEvent.isComposing : event.isComposing);
}

function subscribeToPlatform() {
  return () => {};
}

function platformShortcut() {
  return /Mac|iPhone|iPad/i.test(navigator.platform) ? "⌘K" : "Ctrl K";
}

function serverShortcut() {
  return "⌘K";
}

const pageIcons = {
  home: Home,
  trending: TrendingUp,
  compare: Columns,
  guide: BookOpen,
  faq: CircleHelp,
} satisfies Record<CommandPageIcon, typeof Home>;

function CommandPageIconView({ icon }: { icon: CommandPageIcon }) {
  const Icon = pageIcons[icon];
  return <span className="command-page-icon" aria-hidden="true"><Icon size={18} variant="soft" trigger="none" /></span>;
}

export function CommandMenuTrigger() {
  const shortcut = useSyncExternalStore(subscribeToPlatform, platformShortcut, serverShortcut);

  return (
    <DialogTrigger asChild>
      <button
        type="button"
        className="command-trigger"
        aria-label={`打开命令面板（${shortcut}）`}
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+K Control+K"
        title={`命令面板（${shortcut}）`}
      >
        <ListView size={18} variant="color" color="var(--violet-11)" trigger="parent" aria-hidden="true" />
        <kbd aria-hidden="true">{shortcut}</kbd>
      </button>
    </DialogTrigger>
  );
}

export function RecentPluginRecorder({ pluginId }: { pluginId: string }) {
  useEffect(() => {
    recordRecentPlugin(browserStorage(), pluginId);
    window.dispatchEvent(new Event(recentPluginsChangeEvent));
  }, [pluginId]);
  return null;
}

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
  const [openState, setOpenState] = useState({ pathname, open: false });
  const open = openState.pathname === pathname && openState.open && !isAdmin;
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  // Keep a single snapshot so an older standalone response cannot resurface
  // when a newer homepage directory is invalidated or unmounted.
  const [source, setSource] = useState<DirectorySource | "error">();
  const data = typeof source === "object" ? source : undefined;
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const composingRef = useRef(false);
  const listboxId = useId();

  const changeOpen = useCallback((next: boolean) => {
    if (next) {
      restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery("");
      setActiveIndex(0);
      setSource(current => current === "error" ? undefined : current);
    }
    setOpenState({ pathname, open: next });
  }, [pathname]);

  useEffect(() => {
    if (isAdmin) return;
    function handleShortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        composingRef.current ||
        isComposing(event) ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey === event.ctrlKey ||
        event.key.toLowerCase() !== "k"
      ) return;
      event.preventDefault();
      if (event.repeat) return;
      changeOpen(!open);
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [changeOpen, isAdmin, open]);

  useEffect(() => {
    const syncRecent = () => setRecentIds(readRecentPluginIds(browserStorage()));
    syncRecent();
    window.addEventListener(recentPluginsChangeEvent, syncRecent);
    window.addEventListener("storage", syncRecent);
    return () => {
      window.removeEventListener(recentPluginsChangeEvent, syncRecent);
      window.removeEventListener("storage", syncRecent);
    };
  }, []);

  useEffect(() => {
    if (!open || isAdmin || source !== undefined) return;
    const controller = new AbortController();
    fetch("/api/command-palette", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("COMMAND_PALETTE_UNAVAILABLE");
        const payload = await response.json() as CommandPaletteData;
        if (!payload || !Array.isArray(payload.plugins) || !payload.presentation?.registry || !payload.presentation?.icons) {
          throw new Error("COMMAND_PALETTE_INVALID");
        }
        return payload;
      })
      .then(payload => {
        if (!controller.signal.aborted) setSource(current => current ?? payload);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSource(current => current ?? "error");
      });
    return () => controller.abort();
  }, [source, isAdmin, open]);

  const groups = useMemo(() => open && data ? buildCommandGroups({
    plugins: data.plugins,
    recentIds,
    query,
    registry: data.presentation.registry,
  }) : [], [open, data, query, recentIds]);
  const items = useMemo(() => flattenCommandGroups(groups), [groups]);
  const selectedIndex = items.length ? Math.min(activeIndex, items.length - 1) : 0;
  const itemIndexes = useMemo(() => new Map(items.map((item, index) => [item.id, index])), [items]);

  useEffect(() => {
    if (!open) return;
    const selected = resultsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    selected?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [selectedIndex, items.length, open]);

  function navigate(item: CommandItem) {
    changeOpen(false);
    router.push(item.href);
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (composingRef.current || isComposing(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!items.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((selectedIndex + step + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = items[selectedIndex];
      if (item) {
        navigate(item);
      } else if (data && query.trim()) {
        changeOpen(false);
        router.push(directorySearchHref(query));
      }
    }
  }

  function clearRecent() {
    clearRecentPluginIds(browserStorage());
    setRecentIds([]);
  }

  return (
    <Dialog open={open && !isAdmin} onOpenChange={changeOpen}>
      <CommandDirectory.Provider value={setSource}>{children}</CommandDirectory.Provider>
      <CatalogPresentation value={data?.presentation}>
          <DialogContent
            className="command-palette"
            onOpenAutoFocus={event => {
              event.preventDefault();
              inputRef.current?.focus();
            }}
            onCloseAutoFocus={event => {
              event.preventDefault();
              const target = restoreFocusRef.current;
              if (target?.isConnected && target !== document.body && target !== document.documentElement) target.focus();
              else document.querySelector<HTMLElement>(".command-trigger")?.focus();
            }}
            onEscapeKeyDown={event => {
              if (composingRef.current || isComposing(event)) event.preventDefault();
            }}
          >
            <DialogTitle className="sr-only">全局命令面板</DialogTitle>
            <DialogDescription className="sr-only">搜索插件，或快速前往常用页面。使用上下方向键选择，回车打开。</DialogDescription>
            <div className="command-search-row">
              <Search size={20} variant="soft" trigger="none" aria-hidden="true" />
              <input
                ref={inputRef}
                className="command-search-input"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                aria-controls={listboxId}
                aria-activedescendant={items.length ? `command-option-${selectedIndex}` : undefined}
                aria-label="搜索插件或页面"
                placeholder="搜索插件或跳转到页面…"
                value={query}
                maxLength={120}
                onChange={event => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onKeyDown={handleInputKeyDown}
              />
              {query && <Button variant="ghost" size="icon" className="command-clear" aria-label="清空搜索" onClick={() => {
                setQuery("");
                setActiveIndex(0);
                inputRef.current?.focus();
              }}>清除</Button>}
            </div>

            {data && !query.trim() && (
              <div className="command-suggestions" role="group" aria-label="热门搜索词">
                <span className="command-suggestions-label">热门搜索</span>
                {quickSearchKeywords.map(keyword => (
                  <button
                    key={keyword}
                    type="button"
                    className="command-suggestion-chip"
                    onClick={() => {
                      setQuery(keyword);
                      setActiveIndex(0);
                      inputRef.current?.focus();
                    }}
                  >
                    {keyword}
                  </button>
                ))}
              </div>
            )}

            <div className="command-results" ref={resultsRef}>
              {!data && source !== "error" && <p className="command-status" role="status">正在读取插件目录…</p>}
              {source === "error" && <div className="command-status command-error" role="alert">
                <p>暂时无法读取插件目录，请稍后重试。</p>
                <Button variant="outline" onClick={() => setSource(undefined)}>重新加载</Button>
              </div>}
              {data && !items.length && <div className="command-empty">
                <span className="command-empty-icon" aria-hidden="true"><Search size={24} variant="soft" trigger="none" /></span>
                <h2>没有找到“{query.trim()}”</h2>
                <p>可以换个关键词，或到首页目录中查看完整结果。</p>
                <Button asChild><Link href={directorySearchHref(query)} onClick={() => changeOpen(false)}>在首页目录中搜索“{query.trim()}”</Link></Button>
              </div>}
              {data && <div id={listboxId} role="listbox" aria-label="命令结果">
                {groups.map(group => <section className="command-group" key={group.id} role="group" aria-label={group.label}>
                  <div className="command-group-heading">
                    <h2>{group.label}</h2>
                    {group.id === "recent" && <Button variant="link" className="command-clear-recent" onClick={clearRecent}>清空</Button>}
                  </div>
                  {group.items.map(item => {
                    const index = itemIndexes.get(item.id)!;
                    const selected = index === selectedIndex;
                    return <button
                      type="button"
                      id={`command-option-${index}`}
                      key={item.id}
                      role="option"
                      aria-selected={selected}
                      className="command-item"
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => navigate(item)}
                    >
                      {item.plugin
                        ? <PluginIcon id={item.plugin.id} category={item.plugin.category} repositoryUrl={item.plugin.repositoryUrl} size="inline" />
                        : <CommandPageIconView icon={item.page!.icon} />}
                      <span className="command-item-copy">
                        <span className="command-item-title">{item.title}</span>
                        <span className="command-item-description">{item.description}</span>
                      </span>
                      <ArrowRight className="command-item-enter" size={16} variant="soft" trigger="none" aria-hidden="true" />
                    </button>;
                  })}
                </section>)}
              </div>}
            </div>

            {data && <div className="command-footer" aria-hidden="true">
              <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
              <span><kbd>Enter</kbd> 打开</span>
              <span><kbd>Esc</kbd> 关闭</span>
              <span className="command-count">{items.length} 项</span>
            </div>}
          </DialogContent>
        </CatalogPresentation>
    </Dialog>
  );
}
