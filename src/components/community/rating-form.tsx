"use client";

import { useId, useState } from "react";
import { Button } from "../ui/button";

export function RatingEditor({ current, busy, waiting, save, guest = false }: {
  current: number | null;
  busy: boolean;
  waiting?: "rate" | "unrate";
  save: (value: number | null) => void;
  guest?: boolean;
}) {
  const labelId = useId();
  const [hovered, setHovered] = useState(0);
  const [focused, setFocused] = useState(0);
  const preview = (busy ? 0 : hovered || focused) || current || 0;

  return <div className="rating-editor">
    <div className="rating-editor-heading">
      <span id={labelId}>{current === null ? "我的评分" : `我的评分（${current} 星）`}</span>
      {current !== null && <Button className="rating-revoke" variant="link" disabled={busy}
        waiting={waiting === "unrate"} onClick={() => save(null)}>撤销评分</Button>}
    </div>
    <div className="star-options" role="group" aria-labelledby={labelId}>
      {[1, 2, 3, 4, 5].map(value => <button key={value} type="button" data-selected={value <= preview}
        aria-label={guest ? `登录并评 ${value} 星` : `${value} 星`}
        aria-pressed={guest ? undefined : value === current} aria-haspopup={guest ? "dialog" : undefined}
        aria-disabled={busy || undefined}
        onPointerEnter={event => { if (event.pointerType === "mouse") setHovered(value); }} onPointerLeave={() => setHovered(0)}
        onFocus={event => setFocused(event.currentTarget.matches(":focus-visible") ? value : 0)} onBlur={() => setFocused(0)}
        onClick={() => { if (!busy && value !== current) save(value); }}>
        <span aria-hidden="true">★</span>
      </button>)}
      <span className="rating-preview" aria-hidden="true">{waiting === "rate" ? "保存中" : preview > 0 && preview + " 星"}</span>
    </div>
    <span className="sr-only" role="status">{waiting === "rate" ? "正在保存评分" : ""}</span>
  </div>;
}
