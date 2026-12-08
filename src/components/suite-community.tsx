"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { Community } from "./community/community";

function subscribe(update: () => void) {
  window.addEventListener("popstate", update);
  return () => window.removeEventListener("popstate", update);
}

/** Keep historical component conversations separate from the new suite rating. */
export function SuiteCommunity({ id, name, members, children }: {
  id: string; name: string; members: { id: string; name: string }[]; children: ReactNode;
}) {
  const search = useSyncExternalStore(subscribe, () => window.location.search, () => "");
  const component = new URLSearchParams(search).get("component");
  const selected = members.find(member => member.id === component);
  const selector = <section className="panel suite-community">
      <h2 className="section-title">套件与历史讨论</h2>
      <p>套件单独评分。合并前各功能的评分和讨论保留在原记录下，不计入套件评分。</p>
      <label htmlFor="suite-discussion">查看讨论 </label>
      <select id="suite-discussion" value={selected?.id ?? id} onChange={event => {
        const url = new URL(window.location.href);
        if (event.target.value === id) url.searchParams.delete("component");
        else url.searchParams.set("component", event.target.value);
        window.history.replaceState(null, "", url);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }}>
        <option value={id}>{name} 套件</option>
        {members.map(member => <option key={member.id} value={member.id}>{member.name}（历史记录）</option>)}
      </select>
    </section>;
  return <Community pluginId={selected?.id ?? id} beforeComments={selector}
    ratingLabel={selected ? "历史评分 · " + selected.name : undefined}>{children}</Community>;
}
