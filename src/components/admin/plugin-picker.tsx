"use client";

import { useEffect, useId, useState } from "react";

import { useInfiniteQuery } from "@tanstack/react-query";
import { adminApi } from "./api";

export type PluginOption = { id: string; name: string };

export function PluginPicker({ label, options, selected, excluded = [], onChange, single = false }: {
  label: string; options: readonly PluginOption[]; selected: string[]; excluded?: string[];
  onChange: (ids: string[]) => void; single?: boolean;
}) {
  const [query, setQuery] = useState("");
  const searchId = useId();
  const [term, setTerm] = useState("");
  const [opened, setOpened] = useState(false);
  const [known, setKnown] = useState(() => new Map(options.map(option => [option.id, option.name])));
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim().toLowerCase()), 180);
    return () => clearTimeout(timer);
  }, [query]);
  const pages = useInfiniteQuery({
    queryKey: ["baseline-options", term], enabled: opened, retry: false, staleTime: 30_000,
    initialPageParam: null as string | null, getNextPageParam: (page: { items: PluginOption[]; nextCursor: string | null }) => page.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ view: "baseline-published", q: term });
      if (pageParam) params.set("cursor", pageParam);
      return adminApi<{ items: PluginOption[]; nextCursor: string | null }>("GET", "/admin/api/plugins?" + params, undefined, false, signal);
    },
  });
  const matches = query.trim().toLowerCase() === term ? pages.data?.pages.flatMap(page => page.items)
    .filter(item => !excluded.includes(item.id)) ?? [] : [];
  return <fieldset className="admin-plugin-picker">
    <legend>{label} <span className="admin-meta">已选 {selected.length}</span></legend>
    <div className="admin-selected-plugins">{selected.map(id => <button type="button" key={id} onClick={() => onChange(selected.filter(value => value !== id))} aria-label={`移除 ${known.get(id) ?? id}`}>
      {known.get(id) ?? id} <span aria-hidden="true">×</span>
    </button>)}</div>
    <label className="admin-sr-only" htmlFor={searchId}>搜索{label}</label>
    <input id={searchId} maxLength={80} onFocus={() => setOpened(true)} value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder="输入插件名称或 ID 搜索" />
    <div className="admin-picker-options">{matches.map(item => <label key={item.id}>
      <input type={single ? "radio" : "checkbox"} name={single ? searchId : undefined} checked={selected.includes(item.id)} onChange={event => {
        setKnown(previous => new Map(previous).set(item.id, item.name));
        onChange(single ? [item.id] : event.currentTarget.checked ? [...selected, item.id] : selected.filter(id => id !== item.id));
      }} />
      <span>{item.name}<small>{item.id}</small></span>
    </label>)}{opened && pages.isSuccess && !matches.length && <p className="admin-meta">没有匹配的插件。</p>}</div>
    {opened && pages.isFetching && <p role="status">正在加载插件…</p>}
    {(pages.isError || pages.hasNextPage) && <button type="button" disabled={pages.isFetching} onClick={() =>
      pages.isError && !pages.isFetchNextPageError ? pages.refetch() : pages.fetchNextPage()}>{pages.isError ? "重试" : "更多插件"}</button>}
  </fieldset>;
}
