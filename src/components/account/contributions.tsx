"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect } from "react";
import { activeContributionMinimum, contributionLabels, type ContributionLevel, type ContributionPage } from "@/lib/contributions";
import { pluginHref } from "@/lib/plugin-links";
import { ContributionBadge } from "../community/contribution-badge";
import { communityRequest, messageFor, RequestError } from "../community/client";
import { Button } from "../ui/button";
import { StateIcon } from "../ui/state-icon";
import RotateCw from "kubai-icons-react/icons/rotate-cw";
import PuzzlePlus from "kubai-icons-react/icons/puzzle-plus";
import { useAccount } from "./session";

const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeZone: "Asia/Shanghai" });

function readPage(id: string, cursor: string | null, signal: AbortSignal) {
  const query = cursor ? "?" + new URLSearchParams({ cursor }) : "";
  return communityRequest<ContributionPage>("/api/account/contributions" + query, {
    signal, headers: { "X-Account-Id": id },
  });
}

export function AccountContributions({ id, level }: { id: string; level: ContributionLevel }) {
  const { refresh } = useAccount();
  const query = useInfiniteQuery({
    queryKey: ["private", id, "contributions"], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => readPage(id, pageParam, signal),
    getNextPageParam: page => page.nextCursor, staleTime: 60_000, retry: false,
  });
  const rows = query.data?.pages.flatMap(page => page.rows);
  const problem = query.error && messageFor(query.error);
  const busy = query.isFetching;
  useEffect(() => {
    if (query.error instanceof RequestError && [401, 409].includes(query.error.status)) void refresh();
  }, [query.error, refresh]);

  return <section aria-labelledby="account-contribution-title" className="account-activity">
    <div className="contribution-identity">
      <h2 id="account-contribution-title" className="section-title">社区贡献</h2>
      <ContributionBadge level={level} size={24} />
    </div>
    {level < 3 && <p className="comment-date">
      累计 {activeContributionMinimum.records} 次采纳并覆盖至少 {activeContributionMinimum.plugins} 个插件后，升为活跃贡献者。同一套件按一个插件计算。
    </p>}
    <Link href="/faq#contributions" className="feedback-correction">了解贡献等级与采纳规则</Link>
    {!rows && !problem && <p className="state-inline" role="status"><StateIcon kind="loading" />正在读取贡献记录…</p>}
    {problem && <div className="state-problem"><p role="alert"><StateIcon kind="error" />{problem}</p>
      <Button variant="outline" disabled={busy} onClick={() => query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()}><RotateCw size={16} variant="soft" trigger="none" aria-hidden="true" />重试</Button>
    </div>}
    {rows?.length === 0 && <div className="account-activity-empty">
      <StateIcon kind="empty" />
      <p>暂无已采纳的贡献</p>
      <p>你可以推荐新插件，或在插件详情页提交纠错、可复现的问题和使用经验。</p>
      <Button asChild variant="outline"><Link href="/submit"><PuzzlePlus size={16} variant="color" color="var(--teal-11)" trigger="parent" aria-hidden="true" />提交插件</Link></Button>
    </div>}
    {rows?.map(row => <article className="account-row" key={row.id}>
      <div>
        <strong>{contributionLabels[row.kind]}</strong>
        <p>{row.plugin ? <Link className="text-accent" href={pluginHref(row.plugin.id)}>{row.plugin.name}</Link> : "插件当前不可见"}</p>
        <time className="comment-date" dateTime={row.acceptedAt}>{date.format(new Date(row.acceptedAt))}采纳</time>
      </div>
    </article>)}
    {query.hasNextPage && !problem && <Button variant="outline" disabled={busy} waiting={busy}
      onClick={() => query.fetchNextPage()}>加载更多</Button>}
  </section>;
}
