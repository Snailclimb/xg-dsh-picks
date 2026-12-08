"use client";

import { useCopy } from "@/components/ui/use-copy";

export function SiteUserId({ id, short = false, descriptionId }: { id: string; short?: boolean; descriptionId?: string }) {
  const { copy, state, busy } = useCopy("站内 ID 已复制");
  const shortId = id.slice(0, 8);
  const failed = state === "failed";

  return (
    <div className="admin-user-id">
      <code id={descriptionId} title={id}>{short ? `ID ${failed ? id : shortId}` : id}</code>
      <button type="button" className="admin-link admin-user-copy" disabled={busy}
        aria-label={`复制站内 ID ${shortId}`} onClick={() => void copy(id)}>复制</button>
      {failed && <span className="admin-user-copy-error admin-meta" role="status">复制失败，请手动选中 ID 复制。</span>}
    </div>
  );
}
