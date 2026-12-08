"use client";

import { useRef } from "react";
import Copy from "kubai-icons-react/icons/copy";
import CopyCheck from "kubai-icons-react/icons/copy-check";
import type { Plugin } from "@/data/catalog-types";
import { Button } from "./ui/button";
import { useCopy } from "./ui/use-copy";

export function InstallCommand({ install, requirements }: { install: NonNullable<Plugin["install"]>; requirements?: string }) {
  const command = useRef<HTMLPreElement>(null);
  const { copy, state, busy } = useCopy("已复制命令");

  return (
    <div className="install-block">
      <span id="install-command-label" className="install-label">安装命令</span>
      {install.environment.trim() !== requirements?.trim() && <p>{install.environment}</p>}
      <div className="command-row">
        <pre id="install-command" ref={command} tabIndex={0} aria-labelledby="install-command-label"><code>{install.command}</code></pre>
        <Button aria-label="复制安装命令" disabled={busy} waiting={state === "waiting"} data-kubai-trigger
          onClick={async () => {
            if (await copy(install.command) === false && command.current) {
              command.current.focus();
              const selection = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(command.current);
              selection?.removeAllRanges();
              selection?.addRange(range);
            }
          }}>
          {state === "copied" ? <CopyCheck size={18} variant="soft" trigger="parent" /> : <Copy size={18} variant="soft" trigger="parent" />}
          {state === "copied" ? "已复制" : "复制"}
        </Button>
      </div>
      {state === "failed" && <p className="inline-problem" role="alert">无法自动复制。请手动复制已选中的命令。</p>}
    </div>
  );
}
