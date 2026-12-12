import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { CompareToggle, CompareChoice, CompareTray } from "./directory-compare";
import { pluginHref } from "@/lib/plugin-links";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import Bookmark from "kubai-icons-react/icons/bookmark";
import BookmarkCheck from "kubai-icons-react/icons/bookmark-check";
import ChevronDown from "kubai-icons-react/icons/chevron-down";
import CircleX from "kubai-icons-react/icons/circle-x";
import Filter from "kubai-icons-react/icons/filter";
import Search from "kubai-icons-react/icons/search";
import type { DirectoryGroup, DirectoryPlugin } from "@/data/catalog-types";
import { categoryRegistry } from "@/data/plugins";
import { useCatalogPresentation } from "./catalog-presentation";
import { directoryUnits, groupDirectory, loadedDirectory, type DirectoryUnit } from "@/lib/directory";
import { isStale } from "@/lib/metrics";
import { initialFilters, sortOptions, type Filters, type Sort } from "@/lib/filters";
import type { CommunityFeed } from "@/lib/community";
import { communityRequest } from "./community/client";
import { PluginStatus } from "./plugin-status";
import { PluginIcon } from "./plugin-icon";
import { DirectoryPluginCard } from "./directory-plugin-card";
import { Button } from "./ui/button";
import { DisclosureChevron } from "./ui/disclosure-chevron";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { StateIcon } from "./ui/state-icon";
import TrendingUp from "kubai-icons-react/icons/trending-up";
import RotateCw from "kubai-icons-react/icons/rotate-cw";

type DirectoryRatings = Record<string, CommunityFeed["rating"]>;
const unrated = { average: null, count: 0 };

function DirectoryCategories({ category, counts, onChange }: {
  category: Filters["category"];
  counts: ReadonlyMap<string, number>;
  onChange: (category: Filters["category"]) => void;
}) {
  const [open, setOpen] = useState(false);
  const registry = useCatalogPresentation()?.registry ?? categoryRegistry;
  const options = [{ id: "", label: "全部" }, ...registry.filter(item => !item.redirectTo)];
  const currentLabel = (category && options.find(({ id }) => id === category)?.label) || "全部插件";
  const currentCount = counts.get(category) ?? 0;

  return <>
    <div className="filter-categories" role="group" aria-label="插件分类">
      {options.map(({ id, label }) => (
        <Button key={id} variant="ghost" className="filter-chip" aria-pressed={category === id}
          onClick={() => onChange(id)}>{label}<span className="chip-count">{counts.get(id) ?? 0}</span></Button>
      ))}
    </div>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="category-picker"
          aria-label={`全部分类，当前：${currentLabel}，${currentCount} 个插件`}>
          <span className="category-picker-current">{currentLabel}<span className="chip-count">{currentCount}</span></span>
          <span className="category-picker-label">全部分类<ChevronDown size={16} variant="soft" trigger="none" aria-hidden="true" /></span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>全部分类</DialogTitle>
        <DialogDescription className="sr-only">选择一个分类筛选插件。每个分类旁显示当前条件下的插件数量。</DialogDescription>
        <div className="category-picker-options" role="group" aria-label="插件分类">
          {options.map(({ id, label }) => (
            <Button key={id} variant="outline" className="category-picker-option" aria-pressed={category === id} onClick={() => {
              onChange(id);
              setOpen(false);
            }}>
              <span>{id ? label : "全部插件"}</span><span className="chip-count">{counts.get(id) ?? 0}</span>
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}

type Props = {
  counts?: { matches: number; units: number };
  directoryPending: boolean;
  directoryFailed: boolean;
  retryDirectory: () => void;
  freshnessAt: number;
  groups: readonly DirectoryGroup[];
  plugins: readonly DirectoryPlugin[];
  results: readonly DirectoryPlugin[];
  categoryCounts: ReadonlyMap<string, number>;
  filters: Filters;
  suggestedQuery?: string;
  favorites: ReadonlySet<string>;
  requestedBatches: number;
  onFilter: (next: Filters, scroll?: boolean) => void;
  onLoadMore: (batches: number) => void;
  openGroup?: string;
  onToggleGroup: (id: string) => void;
  onOpenPlugin: () => void;
  search: string;
  onFavorite: (plugin: DirectoryPlugin, trigger: HTMLElement) => void;
  favoriteProblem?: string;
  favoritesReady: boolean;
  favoritesState: "loading" | "failed" | "ready";
  onRetryFavorites: () => Promise<void>;
  loggedIn: boolean;
  onRequireLogin: (savedAfterLogin?: true) => void;
  onRetrySave?: () => void;
};

export function PluginDirectory({ plugins, groups, results, counts, directoryPending, directoryFailed, retryDirectory, categoryCounts, filters, suggestedQuery, requestedBatches, onFilter, onLoadMore, favoriteProblem, favoritesState, onRetryFavorites, loggedIn, onRequireLogin, onRetrySave, ...cards }: Props) {
  const registry = useCatalogPresentation()?.registry ?? categoryRegistry;
  const activeCategoryLabel = filters.category ? registry.find(item => item.id === filters.category)?.label : undefined;
  const hasSecondaryFilters = Boolean(filters.category || filters.saved || filters.featured);
  const hasFilters = Boolean(filters.query || filters.category || filters.saved || filters.featured);
  const noFavorites = filters.saved && favoritesState === "ready" && loggedIn && cards.favorites.size === 0;
  const EmptyResultsIcon = noFavorites ? Bookmark : filters.query ? Search : Filter;
  const favoritesPending = filters.saved && favoritesState !== "ready";
  const favoritesBlocked = filters.saved && favoritesState === "ready" && !loggedIn;
  const grouped = groupDirectory(filters);
  const units = useMemo(() => directoryUnits(results, grouped ? groups : []), [results, groups, grouped]);
  const { batches, visible, hasMore } = loadedDirectory(units, requestedBatches);
  const matchCount = counts?.matches ?? results.length;
  const unitCount = counts?.units ?? units.length;
  const staleDownloads = useMemo(() => {
    let count = 0;
    const ends: string[] = [];
    let missingEnd = 0;
    for (const unit of visible) {
      const items = unit.type === "plugin" ? [unit.plugin] : unit.plugins;
      for (const item of items) {
        const dl = item.metrics.npm.downloads;
        if (dl && isStale(dl.lastSuccessAt, cards.freshnessAt)) {
          count += 1;
          const end = dl.end?.trim();
          if (end) ends.push(end);
          else missingEnd += 1;
        }
      }
    }
    ends.sort();
    return { count, earliest: ends[0], latest: ends.at(-1), missingEnd };
  }, [visible, cards.freshnessAt]);
  const suppressCardStale = staleDownloads.count >= 2;
  const grid = useRef<HTMLDivElement>(null);
  const focusIndex = useRef<number | null>(null);
  const ratingQuery = useQuery({
    queryKey: ["directory-ratings"], staleTime: 30_000, retry: false,
    queryFn: ({ signal }) => communityRequest<DirectoryRatings>("/api/catalog/ratings", { credentials: "omit", signal }),
  });
  const ratings = ratingQuery.data ?? (ratingQuery.isError ? "unavailable" : "loading");

  useLayoutEffect(() => {
    const index = focusIndex.current;
    if (index === null) return;
    if (directoryPending && !directoryFailed && requestedBatches > 1) return;
    focusIndex.current = null;
    if (directoryFailed || requestedBatches === 1) return;
    grid.current?.children.item(index)?.querySelector<HTMLElement>("a[href], button[aria-expanded]")
      ?.focus({ preventScroll: true });
  }, [visible.length, requestedBatches, directoryPending, directoryFailed]);

  return (
    <section className="directory-section" id="plugins" aria-labelledby="directory-title">
      <div className="directory-heading directory-tools-heading">
        <h2 id="directory-title" className="section-title" tabIndex={-1}>浏览插件</h2>
        <Link className="rising-entry" href={filters.category ? "/trending?category=" + encodeURIComponent(filters.category) : "/trending"}><TrendingUp size={18} variant="color" color="var(--teal-11)" trigger="parent" aria-hidden="true" />本周上升榜</Link>
      </div>

      <div className="filter-panel">
        <div className="filter-options">
          <DirectoryCategories category={filters.category} counts={categoryCounts}
            onChange={(category) => onFilter({ ...filters, category })} />
          <div className="directory-controls">
            <CompareToggle />
            <label className="directory-sort">
              <span className="sr-only">排序</span>
              <select value={filters.sort} onChange={(event) => {
                const sort = event.currentTarget.value;
                const option = sortOptions.find(({ id }) => id === sort);
                if (option) onFilter({ ...filters, sort: option.id });
              }}>
                {sortOptions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <Button variant="outline" className="saved-filter" aria-pressed={filters.saved} onClick={() => {
              if (!loggedIn && !filters.saved) {
                onRequireLogin(true);
                return;
              }
              onFilter({ ...filters, saved: !filters.saved });
            }}>
              {filters.saved ? <BookmarkCheck size={18} variant="color" trigger="parent" active={true} /> : <Bookmark size={18} variant="soft" trigger="parent" active={false} />}
              仅收藏
            </Button>
          </div>
        </div>
        <div className="filter-result">
          <p id="result-count" aria-live="polite" aria-atomic="true">
            {!directoryPending && matchCount > 0 && (
              unitCount < matchCount
                ? <span>共 {unitCount} 项<span className="result-count-detail">（含 {matchCount} 个插件，套件与同仓库已分组）</span></span>
                : <span>共 {matchCount} 个插件</span>
            )}
            {!directoryPending && matchCount === 0 && <span className="sr-only">没有结果</span>}
          </p>
          {filters.featured && (
            <Button variant="ghost" className="query-remove" aria-label="移除精选条件" onClick={() => onFilter({ ...filters, featured: false })}>
              精选<CircleX size={14} variant="soft" trigger="parent" />
            </Button>
          )}
          {filters.query && (
            <Button variant="ghost" className="query-remove" aria-label={`移除关键词 “${filters.query}”`} onClick={() => onFilter({ ...filters, query: "" })}>
              <span className="query-term">“{filters.query}”</span><CircleX size={14} variant="soft" trigger="parent" />
            </Button>
          )}
          {hasFilters && <Button variant="link" className="clear-filters" onClick={() => onFilter({ ...initialFilters, sort: filters.sort }, true)}>清除条件</Button>}
        </div>
        {!directoryPending && results.length > 0 && (filters.sort === "recommended" || filters.sort === "newest") && <p className="evidence-note">{filters.sort === "recommended" ? "综合热度、维护活跃度与收录时间排序，精选不额外加权。" : "按收录日期排序，历史条目采用审核日期。"}</p>}
        {!directoryPending && results.length > 0 && filters.sort === "stars" && (
          <details className="evidence-disclosure">
            <summary>Star 排序说明：含独立仓库与宿主仓库 Star</summary>
            <p>标有「宿主 Star」的插件位于多插件或宿主仓库的子目录中，数字代表整个仓库的热度，而非该插件单独的 Star；未标注的条目反映插件自身仓库的 Star。</p>
          </details>
        )}
        {!directoryPending && results.length > 0 && suppressCardStale && (
          <p className="evidence-note">
            {staleDownloads.latest
              ? staleDownloads.missingEnd > 0
                ? `当前列表中有 ${staleDownloads.count} 项的近 30 天下载数据待更新（已记录统计周期截至 ${staleDownloads.earliest === staleDownloads.latest ? staleDownloads.latest : `${staleDownloads.earliest} 至 ${staleDownloads.latest}`}，部分条目缺统计截止日）。`
                : `当前列表中有 ${staleDownloads.count} 项的近 30 天下载数据统计周期截至 ${staleDownloads.earliest === staleDownloads.latest ? staleDownloads.latest : `${staleDownloads.earliest} 至 ${staleDownloads.latest}`}，待后续周期刷新。`
              : `当前列表中有 ${staleDownloads.count} 项的近 30 天下载数据待更新（暂缺统计截止日）。`}
          </p>
        )}
        {favoriteProblem && <div className="favorite-problem">
          <p role="alert">{favoriteProblem}</p>
          <Button variant="link" onClick={onRetrySave}>重试保存</Button>
        </div>}
      </div>

      {directoryFailed && <div role="alert">暂时无法读取完整目录。<Button variant="link" onClick={retryDirectory}>重试</Button></div>}
      {directoryPending ? (
        directoryFailed ? null : <p role="status">正在读取完整目录…</p>
      ) : results.length ? (
        <>
          <DirectoryGrid gridRef={grid} units={visible} ratings={ratings} sort={filters.sort} suppressStaleBadge={suppressCardStale} {...cards} />
          <div className="directory-load-more">
            <p role="status">已显示 {visible.length} / {unitCount} {grouped ? "项" : "个插件"}</p>
            {!directoryFailed && visible.length < unitCount && <Button variant="outline" aria-controls="directory-grid" disabled={!hasMore} onClick={() => {
              focusIndex.current = visible.length;
              onLoadMore(batches + 1);
            }}>{hasMore ? "加载更多" : "正在读取完整目录…"}</Button>}
          </div>
        </>
      ) : favoritesBlocked ? (
        <div className="empty-state">
          <Bookmark size={44} variant="soft" trigger="none" />
          <h3>登录后查看收藏</h3>
          <p>登录后可筛选收藏，或在个人中心查看。</p>
          <Button onClick={() => onRequireLogin()}>登录</Button>
        </div>
      ) : favoritesPending ? (
        <div className="empty-state">
          {favoritesState === "loading" ? <p className="state-inline" role="status"><StateIcon kind="loading" />正在读取收藏…</p> : <>
            <StateIcon kind="error" />
            <h3>暂时无法读取收藏</h3>
            <p>请检查网络连接后重试。</p>
            <Button variant="outline" onClick={() => { void onRetryFavorites(); }}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />重试</Button>
          </>}
        </div>
      ) : (
        <div className="empty-state">
          <EmptyResultsIcon size={32} variant="color" trigger="none" />
          <h3>{noFavorites ? "暂无收藏" : filters.query ? `没有与“${filters.query}”匹配的插件` : "没有符合条件的插件"}</h3>
          <p>{noFavorites ? "收藏插件后，可在这里找到。"
            : filters.query ? "试试更短的关键词，或换成用途来搜。"
            : "换一个分类，或关闭仅收藏。"}</p>
          <div className="status-page-actions">
            {suggestedQuery && <Button onClick={() => onFilter({ ...filters, query: suggestedQuery }, true)}>试搜「{suggestedQuery}」</Button>}
            {filters.query && hasSecondaryFilters && (
              <Button variant={suggestedQuery ? "outline" : "default"} onClick={() => onFilter({ ...filters, query: "" }, true)}>
                {activeCategoryLabel ? `移除关键词，保留「${activeCategoryLabel}」` : "移除关键词，保留当前筛选"}
              </Button>
            )}
            <Button variant={suggestedQuery || (filters.query && hasSecondaryFilters) ? "ghost" : "outline"} onClick={() => onFilter({ ...initialFilters, sort: filters.sort }, true)}>
              {hasSecondaryFilters && filters.query ? "清除全部条件" : "返回全部插件"}
            </Button>
          </div>
        </div>
      )}
      {!counts && <CompareTray plugins={plugins} search={cards.search} onNavigate={cards.onOpenPlugin} />}
    </section>
  );
}

type CardControls = Pick<Props, "freshnessAt" | "favorites" | "favoritesReady" | "search" | "onFavorite" | "onOpenPlugin"> & { sort: Sort; ratings: DirectoryRatings | "loading" | "unavailable"; suppressStaleBadge?: boolean };

function DirectoryGrid({ units, gridRef, openGroup, onToggleGroup, ...cards }: CardControls & Pick<Props, "openGroup" | "onToggleGroup"> & {
  units: readonly DirectoryUnit[];
  gridRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div id="directory-grid" className="directory-grid" ref={gridRef}>
      {units.map((unit) => {
        if (unit.type === "plugin") {
          return <PluginCard key={unit.plugin.id} plugin={unit.plugin} {...cards} />;
        }
        const { group, plugins } = unit;
        const open = openGroup === group.id;
        const regionId = `directory-group-${group.id}`;
        const titleId = `${regionId}-title`;
        const parent = plugins.find(({ id }) => id === group.parentPluginId);
        const category = parent?.category ?? plugins[0]?.category ?? "interface";
        const repository = parent ?? (plugins.every((plugin) => plugin.repositoryUrl === plugins[0]?.repositoryUrl) ? plugins[0] : undefined);
        return (
          <section
            className="directory-group"
            data-category={category}
            data-directory-group={group.id}
            data-expanded={open}
            aria-labelledby={titleId}
            key={group.id}
          >
            <div className="directory-row">
              <div className="plugin-top">
                <PluginIcon collection category={category} />
                <div className="plugin-name">
                  <h3 id={titleId}>{group.name}</h3>
                  <p>{group.kind === "suite" ? "套件" : "同仓库集合"}<span className="group-count">{plugins.length} 个插件</span></p>
                </div>
              </div>
              <div className="directory-row-copy">{parent ? <p>{parent.shortDescription || parent.summary}</p> : group.reason && <p>{group.reason}</p>}</div>
              <div className="directory-row-actions">
                {repository?.metrics.github?.archived === true && <PluginStatus kind="archive" />}
                {parent?.featured && <PluginStatus kind="editorial" />}
                <Button
                  variant="link"
                  className="card-link"
                  aria-label={`${open ? "收起插件" : "展开插件"} ${group.name}`}
                  aria-expanded={open}
                  aria-controls={regionId}
                  onClick={() => onToggleGroup(group.id)}
                >
                  {open ? "收起插件" : "展开插件"}
                  <DisclosureChevron />
                </Button>
                {parent && <Button asChild variant="link" className="card-link">
                  <Link href={pluginHref(parent.id, cards.search)} prefetch={false} onNavigate={cards.onOpenPlugin} aria-label={`查看套件：${parent.name}`}>查看套件</Link>
                </Button>}
              </div>
            </div>
            <div id={regionId} hidden={!open}>
              {open && (
                <div className="group-members">
                  {plugins.map((plugin) => {
                    const relation = plugin.id === group.parentPluginId ? "套件安装包"
                      : group.standaloneIds?.includes(plugin.id) ? "独立安装"
                      : group.kind === "suite" ? "套件成员" : undefined;
                    return <PluginCard key={plugin.id} plugin={plugin} relation={relation} headingLevel="h4" {...cards} />;
                  })}
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}


function PluginCard({ plugin, relation, headingLevel: Heading = "h3", sort, ratings, freshnessAt, favorites, favoritesReady, search, onFavorite, onOpenPlugin, suppressStaleBadge }: CardControls & {
  plugin: DirectoryPlugin;
  relation?: string;
  headingLevel?: "h3" | "h4";
}) {
  const saved = favorites.has(plugin.id);
  const favoriteLabel = `收藏 ${plugin.name}`;
  const rating = typeof ratings === "string" ? ratings : Object.hasOwn(ratings, plugin.id) ? ratings[plugin.id] : unrated;
  return <DirectoryPluginCard showAuthorCard plugin={plugin} relation={relation} headingLevel={Heading} sort={sort}
    rating={rating} freshnessAt={freshnessAt} search={search} onNavigate={onOpenPlugin} suppressStaleBadge={suppressStaleBadge}
    footerAction={<CompareChoice id={plugin.id} name={plugin.name} />}
    action={<Button size="icon" variant="ghost" className="card-bookmark" aria-label={favoriteLabel} title={favoriteLabel} aria-pressed={saved} disabled={!favoritesReady} onClick={event => onFavorite(plugin, event.currentTarget)}>
      {saved ? <BookmarkCheck size={18} variant="color" trigger="parent" active={true} />
        : <Bookmark size={18} variant="soft" trigger="parent" active={false} />}
    </Button>} />;
}
