"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import Bell from "kubai-icons-react/icons/bell";
import RotateCw from "kubai-icons-react/icons/rotate-cw";
import MailCheck from "kubai-icons-react/icons/mail-check";
import Compass from "kubai-icons-react/icons/compass";
import { notificationCursors, notificationPage, refreshNotifications } from "./notification-queries";
import { notificationGroups, type NotificationGroup, type NotificationItem } from "@/lib/notifications";
import { parseNotificationBlocks } from "@/lib/notification-format";
import { accountMutation, useAccount } from "./session";
import { communityRequest, messageFor } from "../community/client";
import { Button } from "../ui/button";
import { StateIcon } from "../ui/state-icon";
import { PluginIcon } from "../plugin-icon";

const labels = { version: "npm 版本更新", github_release: "GitHub Release", announcement: "重大更新公告", reply: "回复了你", comment: "收藏插件的新评论", like: "评论获赞" };
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });

function NotificationBody({ row }: { row: NotificationItem }) {
  if (row.kind !== "github_release") {
    return <p className="notification-body">{row.text}</p>;
  }
  const blocks = parseNotificationBlocks(row.text);
  if (blocks.length === 0) return null;
  return <div className="notification-body notification-body-structured">
    {blocks.map((block, index) => block.type === "list"
      ? <ul className="notification-points" key={index}>
          {block.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}
        </ul>
      : <p key={index}>{block.text}</p>)}
  </div>;
}
export function AccountNotifications({ userId }: { userId: string }) {
  const client = useQueryClient();
  const { notifyNotificationsRead } = useAccount();
  const requestedGroup = useSearchParams().get("group");
  const group = requestedGroup === "updates" || requestedGroup === "community" ? requestedGroup : "all";
  const [depths, setDepths] = useState(() => ({
    all: notificationCursors(client, userId, Infinity, true, "all").length,
    updates: notificationCursors(client, userId, Infinity, true, "updates").length,
    community: notificationCursors(client, userId, Infinity, true, "community").length,
  }));
  const cursors = notificationCursors(client, userId, depths[group], false, group);
  const pages = useQueries({ queries: cursors.map(cursor => notificationPage(userId, cursor, group)) });
  const first = pages[0].data;
  const totals = first ?? client.getQueryData(notificationPage(userId, null).queryKey);
  const rows = pages.flatMap(page => page.data?.rows ?? []);
  const last = pages.at(-1);
  const read = useMutation({
    mutationFn: async (ids: string[]) => {
      const readIds: string[] = [];
      for (let offset = 0; offset < ids.length; offset += 100) {
        const confirmed = await communityRequest<{ readIds: string[] }>("/api/account/notifications",
          accountMutation("POST", userId, { ids: ids.slice(offset, offset + 100) }));
        readIds.push(...confirmed.readIds);
      }
      return readIds;
    },
    // Earlier batches may already be committed even if the last request failed.
    onSettled: readIds => notifyNotificationsRead(userId, readIds),
  });
  const failed = pages.find(page => page.error);
  const problem = failed?.error ?? read.error;
  const busy = read.isPending || pages.some(page => page.isFetching);
  function selectGroup(next: NotificationGroup) {
    if (group === next) return;
    const url = new URL(window.location.href);
    if (next === "all") url.searchParams.delete("group");
    else url.searchParams.set("group", next);
    window.history.replaceState(null, "", url);
    read.reset();
  }
  function refresh() {
    read.reset();
    void refreshNotifications(client, userId);
  }
  const hasUnread = rows.some(row => !row.read);
  return <section className="account-activity" aria-label="消息中心">
    <div className="notification-toolbar"><div><h2>消息中心 {totals && totals.unread > 0 && <span className="notification-unread-count">{totals.unread} 条未读</span>}</h2>
      <p>收藏插件的历次更新、重大公告与讨论，以及收到的回复和赞。</p></div>
      {first && <div className="notification-actions">
        <Button variant="outline" disabled={busy} onClick={refresh}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />刷新</Button>
        {hasUnread && (
          <Button variant="outline" disabled={busy} onClick={() => read.mutate(rows.filter(row => !row.read).map(row => row.id))}>
            <MailCheck size={16} variant="color" color="var(--teal-11)" trigger="parent" aria-hidden="true" />将本页标为已读
          </Button>
        )}
      </div>}
    </div>
    <div className="notification-filters" role="group" aria-label="消息类别">
      {(Object.keys(notificationGroups) as NotificationGroup[]).map(key => <Button key={key} variant="ghost"
        aria-pressed={key === group} onClick={() => selectGroup(key)}>
        {notificationGroups[key]} {totals && <span>{totals.counts[key]}</span>}
      </Button>)}
    </div>
    {problem && <div className="state-problem"><p role="alert"><StateIcon kind="error" />{messageFor(problem)}</p><Button variant="outline" onClick={() => failed ? failed.refetch() : read.mutate(read.variables!)} disabled={busy}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />重试</Button></div>}
    {!first && !problem && <p className="state-inline" role="status"><StateIcon kind="loading" />正在加载消息…</p>}
    {first?.rows.length === 0 && group !== "all" && <p className="state-inline" role="status">暂无{notificationGroups[group]}消息</p>}
    {first?.rows.length === 0 && group === "all" && <div className="account-activity-empty"><StateIcon kind="empty" /><p>暂时没有消息</p><p>收藏感兴趣的插件，或参与讨论，后续动态会在这里提醒你。</p><Button asChild variant="outline"><Link href="/#plugins"><Compass size={16} variant="soft" trigger="none" aria-hidden="true" />浏览插件</Link></Button></div>}
    {rows.length > 0 && <div className="notification-list">
      {rows.map(row => <article className="notification-row" data-unread={!row.read} data-kind={row.kind} data-category={row.pluginCategory} key={row.id}>
        {row.pluginCategory && <PluginIcon id={row.pluginId} category={row.pluginCategory} repositoryUrl={row.pluginRepositoryUrl} />}
        <div className="notification-main">
          <div className="notification-header">
            <div className="notification-meta">
              <span className="notification-plugin">{row.pluginName}</span>
              <span className="notification-kind">{!row.read && <span className="notification-dot" aria-label="未读" />}{labels[row.kind]}</span>
              <time className="notification-time" dateTime={row.createdAt}>{date.format(new Date(row.createdAt))}</time>
            </div>
            {!row.read && <Button className="notification-mark-read" variant="ghost" disabled={busy} onClick={() => read.mutate([row.id])}>标为已读</Button>}
          </div>
          {row.title && <h3 className="notification-title">{row.title}</h3>}
          <NotificationBody row={row} />
          {(row.href || row.sourceUrl) && <div className="notification-links">
            {row.href && <Link href={row.href} className="notification-action-link">查看讨论</Link>}
            {row.sourceUrl && <a href={row.sourceUrl} target="_blank" rel="noopener noreferrer" className="notification-action-link">查看更新来源 ↗</a>}
          </div>}
        </div>
      </article>)}
    </div>}
    {last?.data?.nextCursor && <Button variant="outline" disabled={busy} onClick={() => setDepths(current => ({ ...current, [group]: cursors.length + 1 }))}>加载更多</Button>}
  </section>;
}

export function NotificationLink({ userId }: { userId: string }) {
  const { data } = useQuery({ ...notificationPage(userId, null), refetchInterval: 60_000, refetchOnWindowFocus: "always" });
  const unread = data?.unread ?? 0;
  return <Link className="notification-link" href="/account?tab=notifications" aria-label={unread ? `消息，${unread} 条未读` : "消息"}><Bell size={18} variant="color" color="var(--amber-11)" trigger="parent" aria-hidden="true" /><span>消息</span>{unread > 0 && <span className="notification-count" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}</Link>;
}
