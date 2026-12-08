"use client";

import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from "react";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import ArrowUpRight from "kubai-icons-react/icons/arrow-up-right";
import BookOpen from "kubai-icons-react/icons/book-open";
import { categoryRegistry } from "@/data/plugins";
import type { CategoryDefinition } from "@/data/category-ids";
import { CatalogPresentation, useCatalogPresentation } from "./catalog-presentation";
import type { DirectoryGroup, DirectoryPlugin } from "@/data/catalog-types";
import type { LoginDestination } from "@/lib/community";
import { readDirectoryPage, writeDirectoryPage } from "@/lib/directory";
import { directoryPositionSnapshot, prepareDirectoryReturn, rememberDirectoryPosition, restoreDirectoryPosition } from "@/lib/directory-position";
import { freshnessSnapshot, subscribeToFreshness } from "@/lib/metrics";
import { findPlugins, initialFilters, readFilters, shorterSearchQuery, writeFilters, type Filters } from "@/lib/filters";
import { directoryQuery } from "@/lib/plugin-links";
import { harnessGuide } from "@/lib/public-site";
import { countCategories, featuredCards, type FeaturedCard, type HomePreview } from "@/lib/home-directory";
import { useHomeDirectory } from "./use-home-directory";
import { FeaturedPlugins } from "./featured-plugins";
import { categoryIcon } from "./icons";
import { PluginDirectory } from "./plugin-directory";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import { Button } from "./ui/button";
import { DisclosureChevron } from "./ui/disclosure-chevron";
import { useAccount } from "./account/session";
import { useFavoriteAction } from "./account/favorite";
import { LoginDialog } from "./account/login-dialog";

const filterChange = "dsh-picks:filter-change";
const tasksOpenKey = "dsh-picks:tasks-open";
const tasksOpenChange = "dsh-picks:tasks-open-change";

function subscribeToTasksOpen(update: () => void) {
  window.addEventListener(tasksOpenChange, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(tasksOpenChange, update);
    window.removeEventListener("storage", update);
  };
}

function readTasksOpen() {
  try {
    return window.localStorage.getItem(tasksOpenKey) !== "0";
  } catch {
    return true;
  }
}

function writeTasksOpen(open: boolean) {
  try {
    window.localStorage.setItem(tasksOpenKey, open ? "1" : "0");
  } catch {
    // Ignore storage unavailability in private browsing modes.
  }
  window.dispatchEvent(new Event(tasksOpenChange));
}

function subscribeToSearch(update: () => void) {
  window.addEventListener("popstate", update);
  window.addEventListener(filterChange, update);
  return () => {
    window.removeEventListener("popstate", update);
    window.removeEventListener(filterChange, update);
  };
}

function browserSearch() {
  return window.location.search;
}

function normalizeLocation(registry: readonly CategoryDefinition[]) {
  const current = browserSearch();
  const canonical = writeDirectoryPage(writeFilters(current, readFilters(current, registry)), readDirectoryPage(current));
  if (canonical !== current) {
    window.history.replaceState(null, "", window.location.pathname + canonical + window.location.hash);
    window.dispatchEvent(new Event(filterChange));
  }
}

function moveTo(destination: "plugins" | "guide") {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(destination)?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
  document.getElementById(destination === "plugins" ? "directory-title" : "guide-title")?.focus({ preventScroll: true });
}

function DirectoryResults({ plugins, taskCounts, position, summary, ...props }: Omit<ComponentProps<typeof PluginDirectory>, "plugins" | "results" | "categoryCounts" | "suggestedQuery"> & {
  plugins: readonly DirectoryPlugin[];
  summary?: HomePreview["summary"];
  taskCounts: ReadonlyMap<string, number>;
  position: ReturnType<typeof directoryPositionSnapshot>;
}) {
  const registry = useCatalogPresentation()?.registry ?? categoryRegistry;
  const { filters, favorites, favoritesState, freshnessAt } = props;
  const results = useMemo(() => summary ? plugins : findPlugins(plugins, filters, favorites, freshnessAt, registry), [summary, plugins, filters, favorites, freshnessAt, registry]);
  const suggestedQuery = useMemo(() => {
    if (summary) return summary.suggestedQuery;
    if (results.length) return;
    const query = shorterSearchQuery(filters.query);
    if (query && findPlugins(plugins, { ...filters, query }, favorites, freshnessAt, registry).length) return query;
  }, [summary, results.length, filters, favorites, freshnessAt, plugins, registry]);
  const categoryCounts = useMemo(() => {
    if (summary) return new Map(Object.entries(summary.categoryCounts));
    if (!filters.query && !filters.saved && !filters.featured) return taskCounts;
    const matches = filters.category ? findPlugins(plugins, { ...filters, category: "" }, favorites, props.freshnessAt, registry) : results;
    return countCategories(matches);
  }, [summary, plugins, filters, favorites, results, taskCounts, props.freshnessAt, registry]);

  useLayoutEffect(() => {
    if (!position || summary || props.directoryPending || (filters.saved && favoritesState !== "ready")) return;
    const frame = requestAnimationFrame(() => restoreDirectoryPosition(position));
    return () => cancelAnimationFrame(frame);
  }, [position, summary, props.directoryPending, filters.saved, favoritesState]);

  return <PluginDirectory {...props} counts={summary} plugins={plugins} results={results} categoryCounts={categoryCounts} suggestedQuery={suggestedQuery} />;
}

export function Home({ preview, renderedAt, initialSearch }: { preview: HomePreview; renderedAt: number; initialSearch: string }) {
  const search = useSyncExternalStore(subscribeToSearch, browserSearch, () => initialSearch);
  const query = directoryQuery(search);
  const directory = useHomeDirectory(preview, query);
  const snapshot = directory.data ?? preview;
  const featured = useMemo(() => directory.data ? featuredCards(directory.data.plugins) : preview.featured, [directory.data, preview]);
  return <CatalogPresentation value={snapshot.presentation}>
    <HomeContent plugins={snapshot.plugins} groups={snapshot.groups} featured={featured} search={search} renderedAt={renderedAt}
      summary={directory.data ? undefined : preview.summary} directoryPending={!directory.validated && (Boolean(directory.data) || query !== initialSearch || readFilters(query).saved)}
      directoryFailed={directory.failed} retryDirectory={directory.retry} />
  </CatalogPresentation>;
}

function HomeContent({ plugins, groups, featured, renderedAt, search, summary, directoryPending, directoryFailed, retryDirectory }: {
  plugins: readonly DirectoryPlugin[];
  groups: readonly DirectoryGroup[];
  renderedAt: number;
  search: string;
  featured: readonly FeaturedCard[];
  summary?: HomePreview["summary"];
  directoryPending: boolean;
  directoryFailed: boolean;
  retryDirectory: () => void;
}) {
  const registry = useCatalogPresentation()?.registry ?? categoryRegistry;
  const freshnessAt = useSyncExternalStore(subscribeToFreshness, freshnessSnapshot, () => renderedAt);
  const knownIds = useMemo(() => new Set(plugins.map(({ id }) => id)), [plugins]);
  const savedPosition = useSyncExternalStore(subscribeToSearch, directoryPositionSnapshot, () => null);
  const position = savedPosition?.search === directoryQuery(search) ? savedPosition : null;
  const filters = useMemo(() => readFilters(search, registry), [search, registry]);
  const filterKey = writeFilters("", filters);
  const batches = readDirectoryPage(search);
  const { favoriteIds, session, refresh } = useAccount();
  const favorites = useMemo(() => new Set([...favoriteIds].filter(id => knownIds.has(id))), [favoriteIds, knownIds]);
  const taskCounts = useMemo(() => summary ? new Map(Object.entries(summary.taskCounts)) : countCategories(plugins), [summary, plugins]);
  const favoriteAction = useFavoriteAction();
  const [loginTarget, setLoginTarget] = useState<LoginDestination>();
  const loggedIn = session.status === "ready" && Boolean(session.data.viewer);
  const loginAvailable = session.status === "ready" ? session.data.loginAvailable : false;
  const [groupSelection, setGroupSelection] = useState<{ filterKey: string; id?: string }>();
  const tasksOpen = useSyncExternalStore(subscribeToTasksOpen, readTasksOpen, () => true);
  const [mobileTasksExpanded, setMobileTasksExpanded] = useState(false);
  const openGroup = groupSelection?.filterKey === filterKey ? groupSelection.id : position?.openGroup;
  const activeCategories = useMemo(() => registry.filter(category => !category.redirectTo), [registry]);

  useEffect(() => {
    if (prepareDirectoryReturn(browserSearch(), "login")) window.dispatchEvent(new Event(filterChange));
    const normalize = () => normalizeLocation(registry);
    normalize();
    window.addEventListener("popstate", normalize);
    return () => window.removeEventListener("popstate", normalize);
  }, [registry]);

  function applyFilters(next: Filters, scroll = false) {
    const current = browserSearch();
    if (writeFilters("", next) !== writeFilters("", readFilters(current, registry))) {
      const updated = writeDirectoryPage(writeFilters(current, next), 1);
      window.history.pushState(null, "", window.location.pathname + updated);
      setGroupSelection(undefined);
      window.dispatchEvent(new Event(filterChange));
    } else {
      retryDirectory();
    }
    if (scroll) moveTo("plugins");
  }

  function loadMore(nextBatches: number) {
    const current = browserSearch();
    const updated = writeDirectoryPage(current, nextBatches);
    if (updated !== current) {
      if (openGroup) setGroupSelection({ filterKey, id: openGroup });
      window.history.replaceState(null, "", window.location.pathname + updated + window.location.hash);
      window.dispatchEvent(new Event(filterChange));
    }
  }

  function openPlugin() {
    rememberDirectoryPosition(openGroup);
  }

  async function favorite(plugin: DirectoryPlugin, trigger: HTMLElement) {
    if (!loggedIn) {
      setLoginTarget({ kind: "home", directory: window.location.search.slice(0, 1200), anchor: "plugins" });
      return;
    }
    const saved = favorites.has(plugin.id);
    if (await favoriteAction.setFavorite(plugin.id, !saved, plugin.name) && saved && filters.saved &&
        (document.activeElement === trigger || !trigger.isConnected)) {
      document.getElementById("directory-title")?.focus({ preventScroll: true });
    }
  }

  const directory = (
    <DirectoryResults
      freshnessAt={freshnessAt}
      groups={groups}
      plugins={plugins}
      taskCounts={taskCounts}
      summary={summary}
      directoryPending={directoryPending}
      directoryFailed={directoryFailed}
      retryDirectory={retryDirectory}
      position={position}
      filters={filters}
      favorites={favorites}
      requestedBatches={batches}
      onFilter={applyFilters}
      onLoadMore={loadMore}
      openGroup={openGroup}
      onToggleGroup={(id) => setGroupSelection({ filterKey, id: openGroup === id ? undefined : id })}
      onOpenPlugin={openPlugin}
      search={search}
      onFavorite={favorite}
      favoriteProblem={favoriteAction.problem}
      favoritesReady={favoriteAction.ready}
      favoritesState={session.status}
      onRetryFavorites={refresh}
      loggedIn={loggedIn}
      onRequireLogin={(savedAfterLogin) => setLoginTarget({ kind: "home", directory: window.location.search.slice(0, 1200), anchor: "plugins", savedAfterLogin })}
      onRetrySave={favoriteAction.retry}
    />
  );

  return (
    <>
      <a href="#main-content" className="skip-link">跳到主要内容</a>
      <SiteHeader query={filters.query} onSearch={(query) => applyFilters({ ...filters, query }, Boolean(query))} />
      <main id="main-content">
        <div className="container-width content-stack">
          <header className="home-intro">
            <h1><span>DeepSeek Harness</span> <span>插件推荐</span></h1>
            <p className="home-catalog-count">已精选 {summary?.total ?? plugins.length} 个插件，感谢 Claude、DeepSeek、GLM、Gemini 等优秀大模型参与筛选</p>
            <a
              className="home-guide-link"
              href={harnessGuide.url}
              target="_blank"
              rel="noopener noreferrer"
              data-kubai-trigger
            >
              <BookOpen className="home-guide-icon" size={16} variant="color" color="var(--accent)" trigger="parent" aria-hidden="true" />
              <span>{harnessGuide.title}</span>
              <ArrowUpRight className="home-guide-arrow" size={15} variant="soft" trigger="none" aria-hidden="true" />
            </a>
          </header>
          <section className="task-section" aria-labelledby="tasks-title">
            <div className="section-head">
              <h2 id="tasks-title" className="section-title">按任务浏览</h2>
              <div className="task-actions">
                <Button variant="link" className="task-browse-all"
                  onClick={() => applyFilters({ ...initialFilters, sort: filters.sort }, true)}>浏览全部插件</Button>
                <Button variant="ghost" className="task-toggle" aria-expanded={tasksOpen} aria-controls="task-grid"
                  onClick={() => writeTasksOpen(!tasksOpen)}>
                  <span>{tasksOpen ? "收起" : `展开 ${activeCategories.length} 个分类`}</span>
                  <DisclosureChevron />
                </Button>
              </div>
            </div>
            {tasksOpen && (
              <>
                <div className="task-grid" id="task-grid" data-mobile-compact={mobileTasksExpanded ? "false" : "true"}>
                  {activeCategories.map(({ id, label, task }) => {
                    const Icon = categoryIcon(id);
                    return (
                      <button className="task-card" data-kubai-trigger data-category={id} key={id} type="button" aria-pressed={filters.category === id} onClick={() => applyFilters({ ...filters, category: id }, true)}>
                        <span className="task-icon"><Icon size={28} variant="color" trigger="parent" /></span>
                        <span className="task-text"><strong>{label}</strong>{task && <small>{task}</small>}</span>
                        <span className="task-card-end">
                          <span className="task-count">{taskCounts.get(id) ?? 0} 个</span>
                          <ArrowRight className="task-arrow" size={16} variant="soft" trigger="none" aria-hidden="true" />
                        </span>
                      </button>
                    );
                  })}
                </div>
                {activeCategories.length > 4 && (
                  <div className="task-mobile-more">
                    <Button variant="outline" aria-expanded={mobileTasksExpanded} aria-controls="task-grid"
                      onClick={() => setMobileTasksExpanded(expanded => !expanded)}>
                      {mobileTasksExpanded ? "收起多余分类" : `全部 ${activeCategories.length} 类`}
                      <DisclosureChevron />
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>

          <FeaturedPlugins featured={featured} search={search} onOpenPlugin={openPlugin}
            onViewAll={() => applyFilters({ ...initialFilters, sort: filters.sort, featured: true }, true)} />
          {directory}

        </div>
      </main>
      <SiteFooter home />
      {loginTarget && <LoginDialog open onOpenChange={(open) => { if (!open) setLoginTarget(undefined); }}
        destination={loginTarget} loginAvailable={loginAvailable}
        beforeRedirect={() => rememberDirectoryPosition(openGroup, "login")} />}
    </>
  );
}
