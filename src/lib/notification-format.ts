import type { NotificationItem } from "./notifications";

const GITHUB_RELEASE_PREFIX = /^GitHub Release\s*[·:：-]\s*/i;

const LOCALE_ALIASES = new Map<string, "zh-hans" | "zh-hant" | "other">([
  ["zh-hans", "zh-hans"],
  ["zh-cn", "zh-hans"],
  ["zh_cn", "zh-hans"],
  ["zh", "zh-hans"],
  ["简体中文", "zh-hans"],
  ["中文", "zh-hans"],
  ["中文（简体）", "zh-hans"],
  ["中文(简体)", "zh-hans"],
  ["simplified chinese", "zh-hans"],
  ["chinese", "zh-hans"],
  ["zh-hant", "zh-hant"],
  ["zh-tw", "zh-hant"],
  ["zh-hk", "zh-hant"],
  ["zh_tw", "zh-hant"],
  ["繁體中文", "zh-hant"],
  ["繁体中文", "zh-hant"],
  ["中文（繁體）", "zh-hant"],
  ["中文(繁體)", "zh-hant"],
  ["traditional chinese", "zh-hant"],
  ["en", "other"],
  ["en-us", "other"],
  ["en-gb", "other"],
  ["english", "other"],
  ["ja", "other"],
  ["ja-jp", "other"],
  ["日本語", "other"],
  ["ko", "other"],
  ["ko-kr", "other"],
  ["한국어", "other"],
  ["fr", "other"],
  ["de", "other"],
  ["es", "other"],
  ["ru", "other"],
]);

const LOCALE_TOKEN =
  "zh-Hans|zh-Hant|zh-CN|zh_CN|zh-TW|zh_TW|zh-HK|zh|简体中文|繁體中文|繁体中文|中文（简体）|中文\\(简体\\)|中文（繁體）|中文\\(繁體\\)|中文|Simplified Chinese|Traditional Chinese|Chinese|en-US|en-GB|en|English|ja-JP|ja|日本語|ko-KR|ko|한국어|fr|de|es|ru";

// Match explicit locale section headers:
// 1. Markdown heading on its own line: "## zh-Hans", "### 简体中文"
// 2. Bold / bracketed marker (line start or inline): "**zh-Hans**", "__en__", "[zh-Hans]"
// 3. Standalone line marker: "zh-Hans" or "zh-Hans:"
const LOCALE_MARKER_RE = new RegExp(
  `(?:^|\\n)[ \\t]*#{1,6}[ \\t]*(${LOCALE_TOKEN})[ \\t]*(?=\\n|$)` +
    `|(?:^|\\s)(?:\\*\\*|__)(${LOCALE_TOKEN})(?:\\*\\*|__)(?:\\s*[:：])?(?=\\s|$)` +
    `|(?:^|\\s)\\[(${LOCALE_TOKEN})\\](?:\\s*[:：])?(?=\\s|$)` +
    `|(?:^|\\n)[ \\t]*(${LOCALE_TOKEN})[ \\t]*[:：]?[ \\t]*(?=\\n|$)`,
  "giu",
);

export function formatNotificationTitle(kind: NotificationItem["kind"], rawTitle: string | null | undefined): string | null {
  const trimmed = rawTitle?.trim() ?? "";
  if (!trimmed) return null;
  if (kind === "github_release") {
    const stripped = trimmed.replace(GITHUB_RELEASE_PREFIX, "").trim();
    return stripped || trimmed;
  }
  return trimmed;
}

export function extractPreferredLocaleSection(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const matches: Array<{ index: number; end: number; bucket: "zh-hans" | "zh-hant" | "other" }> = [];
  LOCALE_MARKER_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = LOCALE_MARKER_RE.exec(normalized)) !== null) {
    const token = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim().toLowerCase();
    const bucket = LOCALE_ALIASES.get(token);
    if (!bucket) continue;
    matches.push({
      index: match.index,
      end: match.index + match[0].length,
      bucket,
    });
  }

  if (matches.length === 0) return normalized;
  // Require either multiple locale sections or a marker right at the start of the notes.
  if (matches.length === 1 && normalized.slice(0, matches[0].index).trim().length > 0) {
    return normalized;
  }

  const sections = matches.map((item, i) => {
    const nextStart = i + 1 < matches.length ? matches[i + 1].index : normalized.length;
    return {
      bucket: item.bucket,
      content: normalized.slice(item.end, nextStart).trim(),
    };
  }).filter(section => section.content.length > 0);

  if (sections.length === 0) return normalized;

  const preferred =
    sections.find(section => section.bucket === "zh-hans") ??
    sections.find(section => section.bucket === "zh-hant") ??
    sections[0];
  return preferred.content;
}

function cleanInlineMarkdown(line: string): string {
  return line
    // Remove markdown images (badges/screenshots add raw URL noise in plain text)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    // Convert markdown links [label](url) -> label
    .replace(/\[([^\]\n]+)\]\((?:https?:\/\/|mailto:|\/)[^)\s]*\)/g, "$1")
    // Strip bold, italic-underline, strikethrough, inline code
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function cleanReleaseMarkdown(raw: string): string {
  const withoutComments = raw
    .replace(/\r\n?/g, "\n")
    .replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*\n?/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const rawLines = withoutComments.split("\n");
  const cleanedLines: string[] = [];
  let inFence = false;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (!trimmed) {
      if (cleanedLines.length > 0 && cleanedLines.at(-1) !== "") cleanedLines.push("");
      continue;
    }
    if (!inFence && /^[-*_]{3,}$/.test(trimmed)) continue;

    if (inFence) {
      cleanedLines.push(trimmed);
      continue;
    }

    const bulletMatch = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      const content = cleanInlineMarkdown(bulletMatch[1]);
      if (content) cleanedLines.push(`- ${content}`);
      continue;
    }

    const headingOrQuote = trimmed.replace(/^#{1,6}\s+/, "").replace(/^>\s?/, "");
    const content = cleanInlineMarkdown(headingOrQuote);
    if (content) cleanedLines.push(content);
  }

  while (cleanedLines.at(-1) === "") cleanedLines.pop();

  // Some upstream release notes put bullet items on a single line ("- item 1 - item 2").
  if (cleanedLines.length === 1 && cleanedLines[0].startsWith("- ") && cleanedLines[0].includes(" - ")) {
    const items = cleanedLines[0]
      .slice(2)
      .split(/\s+-\s+/)
      .map(item => item.trim())
      .filter(Boolean);
    if (items.length > 1) {
      return items.map(item => `- ${item}`).join("\n");
    }
  }

  return cleanedLines.join("\n").trim();
}

export function truncateNotificationText(text: string, maxLength = 320): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;

  const slice = trimmed.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "");
  const minBoundary = Math.floor(maxLength * 0.6);

  const newlineBreak = slice.lastIndexOf("\n");
  if (newlineBreak >= minBoundary) {
    return `${slice.slice(0, newlineBreak).trimEnd()}…`;
  }

  const sentenceBreak = Math.max(
    slice.lastIndexOf("。"),
    slice.lastIndexOf("；"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
    slice.lastIndexOf(". "),
    slice.lastIndexOf("; "),
  );
  if (sentenceBreak >= minBoundary) {
    return `${slice.slice(0, sentenceBreak + 1).trimEnd()}…`;
  }

  const spaceOrCommaBreak = Math.max(slice.lastIndexOf("，"), slice.lastIndexOf(", "), slice.lastIndexOf(" "));
  if (spaceOrCommaBreak >= minBoundary) {
    return `${slice.slice(0, spaceOrCommaBreak).replace(/[，,、\s]+$/, "")}…`;
  }

  return `${slice.trimEnd()}…`;
}

export function formatReleaseNoteExcerpt(rawBody: string, maxLength = 320): string {
  const preferred = extractPreferredLocaleSection(rawBody);
  const cleaned = cleanReleaseMarkdown(preferred);
  const fallback = cleaned || cleanReleaseMarkdown(rawBody);
  return truncateNotificationText(fallback, maxLength);
}

export type NotificationBlock =
  | { type: "paragraph"; text: string }
  | { type: "list"; items: string[] };

export function parseNotificationBlocks(text: string): NotificationBlock[] {
  const lines = text.split("\n");
  const blocks: NotificationBlock[] = [];
  let listItems: string[] = [];
  let paragraphLines: string[] = [];

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ type: "list", items: listItems });
      listItems = [];
    }
  };
  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ type: "paragraph", text: paragraphLines.join("\n") });
      paragraphLines = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      flushParagraph();
      continue;
    }
    if (trimmed.startsWith("- ")) {
      flushParagraph();
      listItems.push(trimmed.slice(2).trim());
    } else {
      flushList();
      paragraphLines.push(trimmed);
    }
  }
  flushList();
  flushParagraph();
  return blocks;
}
