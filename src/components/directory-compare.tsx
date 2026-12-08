"use client";

import Link from "next/link";
import Columns from "kubai-icons-react/icons/columns";
import ArrowRight from "kubai-icons-react/icons/arrow-right";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import { compareHref, compareLimit } from "@/lib/plugin-compare";
import { Button } from "./ui/button";

type Choice = { id: string; name: string };
type Selection = { active: boolean; items: Choice[] };
const initial: Selection = { active: false, items: [] };
const key = "dsh-picks:compare";
let selection = initial;
let initialized = false;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!initialized) {
    initialized = true;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
      if (saved?.active && Array.isArray(saved.items)) selection = { active: true,
        items: saved.items.filter((item: Choice) => item && typeof item.id === "string" && typeof item.name === "string").slice(0, compareLimit) };
    } catch { /* Storage is optional. */ }
  }
  return () => { listeners.delete(listener); };
}
function change(next: Selection) {
  selection = next;
  try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep this tab's selection in memory. */ }
  listeners.forEach(listener => listener());
}
function useSelection() {
  return useSyncExternalStore(subscribe, () => selection, () => initial);
}

export function CompareToggle() {
  const current = useSelection();
  return <Button className="compare-toggle" variant="outline" aria-pressed={current.active} onClick={() => change(current.active ? initial : { active: true, items: [] })}>
    <Columns size={18} variant="color" color="var(--violet-11)" trigger="parent" aria-hidden="true" />{current.active ? "退出对比" : "插件对比"}</Button>;
}
export function CompareChoice({ id, name }: Choice) {
  const { active, items } = useSelection();
  if (!active) return null;
  const checked = items.some(item => item.id === id);
  return <label className="compare-choice"><input type="checkbox" aria-label={"对比 " + name} checked={checked}
    disabled={!checked && items.length >= compareLimit} onChange={() => change({ active, items: checked
      ? items.filter(item => item.id !== id) : [...items, { id, name }] })} />{checked ? "已加入对比" : "加入对比"}</label>;
}
export function CompareTray({ plugins, search, onNavigate }: { plugins: readonly Choice[]; search: string; onNavigate: () => void }) {
  const { active, items } = useSelection();
  if (!active) return null;
  return <aside className="compare-tray" aria-label="待对比插件"><span className="tray-count" role="status"><Columns size={18} variant="color" color="var(--violet-11)" trigger="none" aria-hidden="true" />已选 <strong>{items.length} / {compareLimit}</strong></span>
    <div className="compare-chips">{items.map(({ id, name }) => <button key={id} type="button" aria-label={"移除 " + name}
      onClick={() => change({ active, items: items.filter(item => item.id !== id) })}>{name} ×</button>)}</div>
    {items.length < compareLimit ? <CompareSearch plugins={plugins} items={items} /> : <span className="tool-subtitle">已选满，可移除后替换</span>}
    {items.length >= 2 ? <Button asChild><Link href={compareHref(items.map(item => item.id), false, search)} onNavigate={onNavigate}>查看对比<ArrowRight size={16} trigger="none" aria-hidden="true" /></Link></Button>
      : <span className="tool-subtitle">请选择 2–3 个插件</span>}</aside>;
}

function CompareSearch({ plugins, items }: { plugins: readonly Choice[]; items: Choice[] }) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const matches = open ? plugins.filter(plugin => !items.some(item => item.id === plugin.id)
    && (plugin.name.toLowerCase().includes(term) || plugin.id.toLowerCase().includes(term))) : [];
  const active = Math.min(index, matches.length - 1);
  const optionId = (i: number) => listId + "-option-" + i;

  function choose({ id, name }: Choice) {
    change({ active: true, items: [...items, { id, name }] });
    setIndex(0);
    setQuery("");
    input.current?.focus();
    if (items.length + 1 === compareLimit) {
      requestAnimationFrame(() => document.querySelector<HTMLAnchorElement>(".compare-tray a")?.focus({ preventScroll: true }));
    }
  }

  return <div className="compare-search" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <input ref={input} role="combobox" aria-label="搜索并加入对比" aria-expanded={open}
      aria-autocomplete="list" aria-controls={open ? listId : undefined}
      aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
      placeholder="搜索插件名或 ID" value={query} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
      onChange={event => { setQuery(event.target.value); setIndex(0); setOpen(true); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { setOpen(false); return; }
        if (event.key === "Enter" && open && matches[active]) {
          event.preventDefault(); choose(matches[active]); return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const next = open ? Math.max(0, Math.min(matches.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))) : 0;
        setOpen(true);
        setIndex(next);
        requestAnimationFrame(() => document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" }));
      }} />
    {open && <div className="compare-options">
      <ul id={listId} role="listbox" aria-label="可加入的插件">
        {matches.map((plugin, i) => <li id={optionId(i)} key={plugin.id} role="option" aria-selected={active === i}
          onPointerMove={event => { if (event.pointerType === "mouse") setIndex(i); }}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(plugin)}>
          <strong>{plugin.name}</strong><small>{plugin.id}</small>
        </li>)}
      </ul>
      {!matches.length && <p role="status">没有匹配的插件</p>}
    </div>}
  </div>;
}
