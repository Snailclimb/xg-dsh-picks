"use client";

import { useState } from "react";
import Link from "next/link";
import ArrowUp from "kubai-icons-react/icons/arrow-up";
import ArrowDown from "kubai-icons-react/icons/arrow-down";
import Minus from "kubai-icons-react/icons/circle-minus";
import List from "kubai-icons-react/icons/list";
import MoreHorizontal from "kubai-icons-react/icons/more-horizontal";
import { maxListEntries, maxNoteLength, type ListLibrary, type PluginList } from "@/lib/plugin-lists";
import { communityRequest, messageFor, RequestError } from "../community/client";
import { CopyPageLink } from "../copy-page-link";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../ui/dialog";
import { listEndpoint, useListLibrary } from "./use-list-library";
import { accountMutation } from "./session";

export function AccountLists({ userId }: { userId: string }) {
  return <Dialog><DialogTrigger asChild><Button variant="outline"><List size={17} variant="color" color="var(--violet-11)" trigger="parent" aria-hidden="true" />管理插件清单</Button></DialogTrigger>
    <DialogContent className="list-manager"><header className="manager-heading"><DialogTitle>我的插件清单</DialogTitle>
      <DialogDescription>从收藏中挑选插件，按用途整理和分享。</DialogDescription></header>
      <div className="manager-body"><Library userId={userId} /></div>
    </DialogContent></Dialog>;
}

function Library({ userId }: { userId: string }) {
  const query = useListLibrary(userId);
  const library = query.data;
  const [draft, setDraft] = useState<PluginList>();
  const [recovery, setRecovery] = useState<PluginList>();
  const [deleting, setDeleting] = useState<PluginList>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setBusy(true);
    try {
      const { data: latest } = await query.refetch({ throwOnError: true });
      if (!latest || !draft) {
        setDeleting(undefined); setError("");
        return;
      }
      const server = latest.lists.find(item => item.id === draft.id);
      if (server && server.revision !== draft.revision) {
        setRecovery(draft);
        setDraft(server);
      } else if (!server && draft.revision > 0) {
        setDraft({ ...draft, id: crypto.randomUUID(), revision: 0, shareToken: null });
        setError("这份清单已被删除。你的编辑仍在，可以另存为新清单。");
        return;
      }
      setError("");
    } catch (problem) { setError(messageFor(problem)); }
    finally { setBusy(false); }
  }

  async function remove(list: PluginList) {
    setBusy(true); setError("");
    try {
      await communityRequest(listEndpoint + "/" + list.id, accountMutation("DELETE", userId, { revision: list.revision }));
      query.applyWrite(list.id);
      setDeleting(undefined);
    } catch (problem) {
      setError(problem instanceof RequestError && problem.code === "LIST_CHANGED" ? "清单已变化，请重新读取后确认删除。" : messageFor(problem));
      setDeleting(undefined);
    } finally { setBusy(false); }
  }

  async function persist(list: PluginList, visibility?: { shared?: boolean; listedOnProfile?: boolean }) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const url = listEndpoint + "/" + list.id;
      let updated: PluginList;
      if (!visibility) {
        const { title, entries, revision } = list;
        updated = await communityRequest<PluginList>(url, accountMutation("PUT", userId, { title, entries, revision }));
      } else {
        const sharing = await communityRequest<Pick<PluginList, "revision" | "shareToken" | "listedOnProfile">>(url,
          accountMutation("PATCH", userId, { revision: list.revision, ...visibility }));
        updated = { ...list, ...sharing };
      }
      query.applyWrite(list.id, updated);
      setDraft(undefined); setRecovery(undefined);
    } catch (problem) {
      setError(problem instanceof RequestError && problem.code === "LIST_CHANGED" ? "清单已变化，请重新读取后编辑。" :
        problem instanceof RequestError && problem.code === "INVALID_LIST_ITEMS" ? "有插件已下架或合并，请重新读取清单。" : messageFor(problem));
    } finally { setBusy(false); }
  }
  const problem = error || (query.error && messageFor(query.error));
  return <>
    {problem && <div role="alert">{problem} <Button variant="link" disabled={busy} onClick={refresh}>重新读取</Button></div>}
    {!library ? !problem && <p role="status">正在读取清单…</p> : draft
      ? <>
        {recovery && <DraftRecovery saved={recovery} current={draft} names={library.names} change={setDraft} busy={busy} />}
        <ListEditor library={library} draft={draft} change={setDraft} busy={busy}
          save={() => persist(draft)} cancel={() => { setDraft(undefined); setRecovery(undefined); setError(""); }} />
      </>
      : <div className="list-stack">
        <div className="tool-actions">
          <Button disabled={busy || !library.favorites.length} onClick={() => {
            setError(""); setDraft({ id: crypto.randomUUID(), title: "", entries: [], shareToken: null, listedOnProfile: false, revision: 0 });
          }}>从收藏新建清单</Button>
          {!library.favorites.length && (
            <Button asChild variant="outline"><Link href="/#plugins">去收藏插件</Link></Button>
          )}
        </div>
        {!library.lists.length && <p>{library.favorites.length ? "还没有插件清单。" : "先收藏感兴趣的插件，再创建清单。"}</p>}
        {library.lists.map(list => <article key={list.id} className="list-entry">
          <h3>{list.title}</h3><p className="tool-subtitle">{list.entries.length} 个插件 · {list.listedOnProfile ? "已在公开主页展示" : list.shareToken ? "持链接可查看" : "仅自己可见"}</p>
          <div className="tool-actions">
            <Button variant="outline" disabled={busy} onClick={() => { setDraft(list); setError(""); }}>编辑</Button>
            {list.shareToken ? (
              <CopyPageLink path={"/lists/" + list.shareToken} label="复制分享链接" />
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => persist(list, { shared: true })}>开启链接分享</Button>
            )}
            <details className="list-more-menu" onKeyDown={event => {
              if (event.key === "Escape" && event.currentTarget.open) {
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}>
              <summary aria-label={`更多操作：${list.title}`}><MoreHorizontal size={16} variant="soft" trigger="none" aria-hidden="true" /><span>更多</span></summary>
              <div className="list-more-panel">
                {list.shareToken && <Link href={"/lists/" + list.shareToken}>查看清单</Link>}
                {list.shareToken && <Button variant="ghost" disabled={busy} onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  void persist(list, { listedOnProfile: !list.listedOnProfile });
                }}>{list.listedOnProfile ? "取消主页展示" : "在公开主页展示"}</Button>}
                {list.shareToken && <Button variant="ghost" disabled={busy} onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  void persist(list, { shared: false });
                }}>撤销分享</Button>}
                <Button variant="ghost" disabled={busy} onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  setError("");
                  setDeleting(list);
                }}>删除清单</Button>
              </div>
            </details>
          </div>
          {deleting?.id === list.id && <div className="list-confirm" role="group" aria-label="确认删除清单">
            <p>删除「{list.title}」（{list.entries.length} 款插件）？{list.shareToken && "现有分享链接也会失效。"}删除后无法恢复。</p>
            <div className="tool-actions"><Button variant="outline" disabled={busy} onClick={() => setDeleting(undefined)}>保留清单</Button>
              <Button disabled={busy} onClick={() => remove(deleting)}>确认删除</Button></div></div>}
        </article>)}
      </div>}
  </>;
}

function DraftRecovery({ saved, current, names, change, busy }: {
  saved: PluginList; current: PluginList; names: Record<string, string>; change: (list: PluginList) => void; busy: boolean;
}) {
  const sameOrder = saved.entries.map(item => item.pluginId).join(",") === current.entries.map(item => item.pluginId).join(",");
  return <fieldset disabled={busy} className="list-confirm"><legend>恢复未保存的编辑</legend>
    <p>下方编辑器已载入最新清单。选择要沿用的草稿内容，核对后保存。</p>
    {saved.title !== current.title && <p>草稿名称：{saved.title} <Button variant="link" onClick={() => change({ ...current, title: saved.title })}>采用名称</Button></p>}
    {!sameOrder && <div><p>草稿顺序：{saved.entries.map(item => names[item.pluginId] ?? item.pluginId).join(" → ")}</p>
      <Button variant="link" onClick={() => change({ ...current, entries: saved.entries.map(item =>
        current.entries.find(entry => entry.pluginId === item.pluginId) ?? item) })}>采用草稿条目和顺序</Button></div>}
    {saved.entries.map(item => {
      const entry = current.entries.find(entry => entry.pluginId === item.pluginId);
      if (!entry || entry.note === item.note) return null;
      return <p key={item.pluginId}>{names[item.pluginId]} · 草稿理由：{item.note || "（空）"} <Button variant="link" onClick={() => change({
        ...current, entries: current.entries.map(other => other === entry ? item : other),
      })}>采用理由</Button></p>;
    })}
  </fieldset>;
}

function ListEditor({ library, draft, change, busy, save, cancel }: {
  library: ListLibrary; draft: PluginList; change: (list: PluginList) => void; busy: boolean; save: () => void; cancel: () => void;
}) {
  const entries = draft.entries;
  function move(from: number, to: number) {
    const reordered = [...entries];
    reordered.splice(to, 0, reordered.splice(from, 1)[0]);
    change({ ...draft, entries: reordered });
  }
  return <form onSubmit={event => { event.preventDefault(); save(); }}>
    <fieldset disabled={busy} className="list-stack"><label className="editor-label">清单名称<input className="list-input" required maxLength={80}
      value={draft.title} onChange={event => change({ ...draft, title: event.target.value })} /></label>
      <fieldset className="editor-options"><legend>从收藏选择 <span>{entries.length} / {maxListEntries}</span></legend><div className="favorite-options">
        {library.favorites.map(id => { const checked = entries.some(entry => entry.pluginId === id);
          return <label key={id}><input type="checkbox" checked={checked} disabled={!checked && entries.length >= maxListEntries}
            onChange={() => change({ ...draft, entries: checked ? entries.filter(entry => entry.pluginId !== id) : [...entries, { pluginId: id, note: "" }] })} />
            {library.names[id]}</label>;
        })}</div></fieldset>
      {entries.map((entry, i) => <div className="editor-item" key={entry.pluginId}>
        <div className="editor-item-head"><span className="editor-position">{i + 1}</span><strong>{library.names[entry.pluginId]}</strong>
          <div className="editor-order">
            <Button variant="ghost" size="icon" disabled={!i} aria-label={"上移 " + library.names[entry.pluginId]} title="上移" onClick={() => move(i, i - 1)}><ArrowUp size={16} trigger="none" /></Button>
            <Button variant="ghost" size="icon" disabled={i === entries.length - 1} aria-label={"下移 " + library.names[entry.pluginId]} title="下移" onClick={() => move(i, i + 1)}><ArrowDown size={16} trigger="none" /></Button>
            <Button variant="ghost" size="icon" aria-label={"移除 " + library.names[entry.pluginId]} title="移除" onClick={() => change({ ...draft, entries: entries.filter(item => item !== entry) })}><Minus size={16} trigger="none" /></Button>
          </div>
        </div>
        <label className="editor-note">选用理由（选填）<input className="list-input" aria-label={library.names[entry.pluginId] + "的选用理由"}
          value={entry.note} maxLength={maxNoteLength} onChange={event => change({ ...draft,
            entries: entries.map((item, index) => index === i ? { ...item, note: event.target.value } : item) })} /></label>
      </div>)}
      <div className="tool-actions editor-save"><Button type="submit" disabled={!draft.title.trim() || !entries.length}>保存清单</Button>
        <Button variant="ghost" onClick={cancel}>取消</Button></div>
    </fieldset>
  </form>;
}
