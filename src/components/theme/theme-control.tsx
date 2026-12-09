"use client";

import { useEffect, useId, useRef, useState } from "react";
import Monitor from "kubai-icons-react/icons/monitor";
import Moon from "kubai-icons-react/icons/moon";
import Sun from "kubai-icons-react/icons/sun";
import { THEME_ACCENTS, type ThemeMode } from "@/lib/theme";
import { CommandMenuTrigger } from "@/components/command-palette";
import { GitHubMark } from "@/components/ui/github-mark";
import { brand } from "@/data/plugins";
import { useTheme } from "./theme-provider";

const MODE_OPTIONS: readonly { id: ThemeMode; label: string; Icon: typeof Sun }[] = [
  { id: "system", label: "系统", Icon: Monitor },
  { id: "light", label: "浅色", Icon: Sun },
  { id: "dark", label: "深色", Icon: Moon },
];

export function ThemeControl() {
  const { mode, resolvedMode, accent, ready, setMode, setAccent } = useTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const activeDark = ready && resolvedMode === "dark";
  const TriggerIcon = activeDark ? Moon : Sun;

  return (
    <>
      <CommandMenuTrigger />
      <a
        className="header-github-link"
        href={brand.repositoryUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="项目已开源，访问 GitHub 仓库"
        title="项目已开源，访问 GitHub 仓库"
      >
        <GitHubMark size={19} />
      </a>
      <div className="theme-control" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="theme-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        aria-label="外观与色系"
        title="外观与色系"
        onClick={() => setOpen((current) => !current)}
      >
        <TriggerIcon size={20} variant="color" trigger="parent" aria-hidden="true" />
        <span className="theme-trigger-dot" aria-hidden="true" />
      </button>
      {open && (
        <div id={panelId} className="theme-panel" role="dialog" aria-label="外观与色系设置">
          <div className="theme-section">
            <p className="theme-section-label">显示模式</p>
            <div className="theme-mode-group" role="group" aria-label="显示模式">
              {MODE_OPTIONS.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  className="theme-mode-button"
                  aria-pressed={ready ? mode === id : id === "system"}
                  onClick={() => setMode(id)}
                >
                  <Icon size={16} variant="color" trigger="parent" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="theme-section">
            <p className="theme-section-label">网站色系</p>
            <div className="theme-accent-grid" role="group" aria-label="网站色系">
              {THEME_ACCENTS.map((item) => {
                const selected = ready ? accent === item.id : item.id === "indigo";
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="theme-accent-button"
                    aria-pressed={selected}
                    onClick={() => setAccent(item.id)}
                  >
                    <span
                      className="theme-accent-swatch"
                      style={{ backgroundColor: activeDark ? item.darkSwatch : item.swatch }}
                      aria-hidden="true"
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      </div>
    </>
  );
}
