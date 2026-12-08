import { toSvg } from "kubai-icons";
import ActivityCheck from "kubai-icons/icons/activity-check";
import AppWindow from "kubai-icons/icons/app-window";
import Archive from "kubai-icons/icons/archive";
import BookOpen from "kubai-icons/icons/book-open";
import BookSearch from "kubai-icons/icons/book-search";
import Bot from "kubai-icons/icons/bot";
import Brain from "kubai-icons/icons/brain";
import Briefcase from "kubai-icons/icons/briefcase";
import Bug from "kubai-icons/icons/bug";
import CalendarClock from "kubai-icons/icons/calendar-clock";
import Code from "kubai-icons/icons/code";
import Cpu from "kubai-icons/icons/cpu";
import Database from "kubai-icons/icons/database";
import FileChart from "kubai-icons/icons/file-chart";
import FileSpreadsheet from "kubai-icons/icons/file-spreadsheet";
import FolderOpen from "kubai-icons/icons/folder-open";
import GitBranch from "kubai-icons/icons/git-branch";
import Globe from "kubai-icons/icons/globe";
import Hash from "kubai-icons/icons/hash";
import HardDrive from "kubai-icons/icons/hard-drive";
import ImageIcon from "kubai-icons/icons/image";
import Kanban from "kubai-icons/icons/kanban";
import KeyRound from "kubai-icons/icons/key-round";
import Languages from "kubai-icons/icons/languages";
import Messages from "kubai-icons/icons/messages";
import Mic from "kubai-icons/icons/mic";
import Monitor from "kubai-icons/icons/monitor";
import Network from "kubai-icons/icons/network";
import NotebookPen from "kubai-icons/icons/notebook-pen";
import Palette from "kubai-icons/icons/palette";
import Presentation from "kubai-icons/icons/presentation";
import Puzzle from "kubai-icons/icons/puzzle";
import Route from "kubai-icons/icons/route";
import ScanText from "kubai-icons/icons/scan-text";
import Search from "kubai-icons/icons/search";
import Settings from "kubai-icons/icons/settings";
import Share from "kubai-icons/icons/share";
import ShieldCheck from "kubai-icons/icons/shield-check";
import Smartphone from "kubai-icons/icons/smartphone";
import Sparkles from "kubai-icons/icons/sparkles";
import Terminal from "kubai-icons/icons/terminal";
import Video from "kubai-icons/icons/video";
import Workflow from "kubai-icons/icons/workflow";
import type { PluginIconKey } from "@/data/plugin-icons";

const iconData: Record<PluginIconKey, Parameters<typeof toSvg>[0]> = {
  agent: Bot, "app-window": AppWindow, archive: Archive, audio: Mic, automation: CalendarClock,
  book: BookOpen, browser: Globe, bug: Bug, chat: Messages, check: ActivityCheck, code: Code,
  design: Palette, desktop: Monitor, diagram: Network, disk: HardDrive, files: FolderOpen,
  github: GitBranch, hash: Hash, image: ImageIcon, kanban: Kanban, key: KeyRound,
  knowledge: Database, language: Languages, library: BookSearch, map: Route, memory: Brain,
  mobile: Smartphone, model: Cpu, office: FileSpreadsheet, parse: ScanText, plugin: Puzzle,
  prompt: NotebookPen, resume: Briefcase, search: Search, security: ShieldCheck, settings: Settings,
  share: Share, slides: Presentation, terminal: Terminal, tool: Sparkles, usage: FileChart,
  video: Video, workflow: Workflow,
};

/**
 * Admin-only icon rendering. Kubai's React component writes inline styles that
 * the admin CSP rejects and Next Image also injects a style attribute. A data
 * URI produced from the trusted, statically imported icon set keeps the policy
 * unchanged; plain <img> is used for uploaded logos.
 */
export function AdminIcon({ iconKey, logo, size = "card" }: {
  iconKey: PluginIconKey;
  logo?: string | null;
  size?: "card" | "title" | "inline";
}) {
  const pixels = size === "title" ? 34 : size === "inline" ? 18 : 24;
  const className = "plugin-icon admin-plain-icon";
  if (logo) {
    return <span className={className} data-size={size} data-logo="true" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element -- Admin CSP rejects next/image inline styles. */}
      <img src={logo} alt="" width={128} height={128} loading="lazy" />
    </span>;
  }
  const svg = toSvg(iconData[iconKey], { size: pixels, variant: "soft", color: "#3a3a44" });
  const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  return <span className={className} data-size={size} aria-hidden="true">
    {/* eslint-disable-next-line @next/next/no-img-element -- Admin CSP rejects next/image inline styles. */}
    <img src={src} alt="" width={pixels} height={pixels} />
  </span>;
}

/** Copy affordance without the client icon component or hover state. */
export function AdminInstallCommand({ install }: { install: { command: string; environment: string } }) {
  return (
    <div className="install-block">
      <label htmlFor="admin-install-command">安装命令</label>
      <p>{install.environment}</p>
      <div className="command-row">
        <input id="admin-install-command" value={install.command} readOnly spellCheck={false} />
      </div>
    </div>
  );
}
