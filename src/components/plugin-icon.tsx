"use client";

import { useState } from "react";
import Image from "next/image";
import ActivityCheck from "kubai-icons-react/icons/activity-check";
import AppWindow from "kubai-icons-react/icons/app-window";
import Archive from "kubai-icons-react/icons/archive";
import Bot from "kubai-icons-react/icons/bot";
import BookOpen from "kubai-icons-react/icons/book-open";
import BookSearch from "kubai-icons-react/icons/book-search";
import Brain from "kubai-icons-react/icons/brain";
import Briefcase from "kubai-icons-react/icons/briefcase";
import Blocks from "kubai-icons-react/icons/blocks";
import Bug from "kubai-icons-react/icons/bug";
import CalendarClock from "kubai-icons-react/icons/calendar-clock";
import Code from "kubai-icons-react/icons/code";
import Cpu from "kubai-icons-react/icons/cpu";
import Database from "kubai-icons-react/icons/database";
import FileChart from "kubai-icons-react/icons/file-chart";
import FileSpreadsheet from "kubai-icons-react/icons/file-spreadsheet";
import FolderOpen from "kubai-icons-react/icons/folder-open";
import GitBranch from "kubai-icons-react/icons/git-branch";
import Globe from "kubai-icons-react/icons/globe";
import HardDrive from "kubai-icons-react/icons/hard-drive";
import Hash from "kubai-icons-react/icons/hash";
import ImageIcon from "kubai-icons-react/icons/image";
import Kanban from "kubai-icons-react/icons/kanban";
import KeyRound from "kubai-icons-react/icons/key-round";
import Languages from "kubai-icons-react/icons/languages";
import Messages from "kubai-icons-react/icons/messages";
import Mic from "kubai-icons-react/icons/mic";
import Monitor from "kubai-icons-react/icons/monitor";
import Network from "kubai-icons-react/icons/network";
import NotebookPen from "kubai-icons-react/icons/notebook-pen";
import Palette from "kubai-icons-react/icons/palette";
import Presentation from "kubai-icons-react/icons/presentation";
import Puzzle from "kubai-icons-react/icons/puzzle";
import Route from "kubai-icons-react/icons/route";
import ScanText from "kubai-icons-react/icons/scan-text";
import Search from "kubai-icons-react/icons/search";
import Settings from "kubai-icons-react/icons/settings";
import Share from "kubai-icons-react/icons/share";
import ShieldCheck from "kubai-icons-react/icons/shield-check";
import Smartphone from "kubai-icons-react/icons/smartphone";
import Sparkles from "kubai-icons-react/icons/sparkles";
import Terminal from "kubai-icons-react/icons/terminal";
import Video from "kubai-icons-react/icons/video";
import Workflow from "kubai-icons-react/icons/workflow";
import type { Category } from "@/data/catalog-types";
import { useCatalogPresentation } from "./catalog-presentation";
import { availableIconImage, githubRepositoryOwner, fallbackIcon, resolveIconFor, type PluginIconKey } from "@/data/plugin-icon-shared";

type Size = "card" | "title" | "inline";

const icons: Record<PluginIconKey, typeof Code> = {
  agent: Bot,
  "app-window": AppWindow,
  archive: Archive,
  audio: Mic,
  automation: CalendarClock,
  book: BookOpen,
  browser: Globe,
  bug: Bug,
  chat: Messages,
  check: ActivityCheck,
  code: Code,
  design: Palette,
  desktop: Monitor,
  diagram: Network,
  disk: HardDrive,
  files: FolderOpen,
  github: GitBranch,
  hash: Hash,
  image: ImageIcon,
  kanban: Kanban,
  key: KeyRound,
  knowledge: Database,
  language: Languages,
  library: BookSearch,
  map: Route,
  memory: Brain,
  mobile: Smartphone,
  model: Cpu,
  office: FileSpreadsheet,
  parse: ScanText,
  plugin: Puzzle,
  prompt: NotebookPen,
  resume: Briefcase,
  search: Search,
  security: ShieldCheck,
  settings: Settings,
  share: Share,
  slides: Presentation,
  terminal: Terminal,
  tool: Sparkles,
  usage: FileChart,
  video: Video,
  workflow: Workflow,
};

const iconSize: Record<Size, number> = { card: 24, title: 34, inline: 18 };

export function PluginIcon({ id, category, repositoryUrl, avatarSrc, collection = false, size = "card", className, override }: {
  id?: string;
  category: Category;
  repositoryUrl?: string;
  avatarSrc?: string;
  collection?: boolean;
  size?: Size;
  className?: string;
  override?: { kind: "icon"; key: PluginIconKey } | { kind: "logo"; src: string };
}) {
  const presentation = useCatalogPresentation();
  const [failed, setFailed] = useState<string[]>([]);
  const classes = ["plugin-icon", className].filter(Boolean).join(" ");
  if (collection) {
    return <span className={classes} data-size={size} data-category={category} aria-hidden="true">
      <Blocks size={iconSize[size]} variant="soft" trigger="none" />
    </span>;
  }
  if (!id) return null;
  const resolved = presentation ? resolveIconFor({ id, category }, presentation.icons) : { kind: "icon" as const, key: fallbackIcon(category) };
  const logo = override?.kind === "logo" ? override.src : override?.kind === "icon" ? undefined
    : resolved.kind === "logo" ? resolved.logo.path : undefined;
  const owner = githubRepositoryOwner(repositoryUrl)?.toLowerCase();
  const avatar = avatarSrc || (owner && presentation?.avatars?.[owner]);
  const source = availableIconImage(logo, avatar, failed);
  if (source) {
    return <span className={classes} data-size={size} data-category={category} data-logo="true" aria-hidden="true">
      <Image src={source} alt="" width={128} height={128} sizes="128px" unoptimized decoding="async" referrerPolicy="no-referrer"
        onError={() => setFailed(previous => [...previous, source])} />
    </span>;
  }
  const key = override?.kind === "icon" ? override.key
    : resolved.kind === "icon" ? resolved.key : presentation?.icons.iconByPlugin[id] ?? fallbackIcon(category);
  const Icon = icons[key];
  return <span className={classes} data-size={size} data-category={category} aria-hidden="true">
    <Icon size={iconSize[size]} variant="soft" trigger="none" />
  </span>;
}
