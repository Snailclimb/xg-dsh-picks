"use client";

import LinkIcon from "kubai-icons-react/icons/link-2";
import { useState } from "react";
import { Button } from "./ui/button";
import { useCopy } from "./ui/use-copy";

export function CopyPageLink({ path, label }: { path: string; label: string }) {
  const { copy, busy, state } = useCopy("链接已复制");
  const [manual, setManual] = useState("");
  return <><Button className="tool-copy" variant="outline" disabled={busy} onClick={async () => {
    const href = new URL(path, window.location.origin).href;
    setManual(await copy(href) ? "" : href);
  }}><LinkIcon size={17} variant="color" color="var(--blue-11)" trigger="parent" aria-hidden="true" />{state === "copied" ? "链接已复制" : label}</Button>
    {manual && <input aria-label="手动复制链接" readOnly value={manual} onFocus={event => event.target.select()} />}</>;
}
