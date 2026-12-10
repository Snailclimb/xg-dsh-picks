import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatNotificationTitle,
  formatReleaseNoteExcerpt,
  parseNotificationBlocks,
  truncateNotificationText,
} from "./notification-format";

test("formatNotificationTitle strips redundant GitHub Release prefix", () => {
  assert.equal(
    formatNotificationTitle("github_release", "GitHub Release · AI-HUB Android 0.5.138（构建 556）"),
    "AI-HUB Android 0.5.138（构建 556）",
  );
  assert.equal(formatNotificationTitle("announcement", "重大功能更新"), "重大功能更新");
  assert.equal(formatNotificationTitle("version", "新版本 1.2.0"), "新版本 1.2.0");
  assert.equal(formatNotificationTitle("reply", null), null);
});

test("formatReleaseNoteExcerpt prefers Simplified Chinese in inline multilingual release notes", () => {
  const inlineBody =
    "**zh-Hans** - 启动更快：冷启动不再逐台读钥匙串，改用本机保存的设备快照做快路，设备多、开机未解锁或凭据读得慢时进首页更快 - 启动不再连着转两次加载：品牌动画退场后那段等设备表的加载纹去掉了，直接进首页 **zh-Hant** - 啟動更快：冷啟動不再逐台讀鑰匙串 **en** - Faster startup: cold starts use a locally saved device snapshot instead of reading the keychain";

  const formatted = formatReleaseNoteExcerpt(inlineBody);
  assert.equal(
    formatted,
    [
      "- 启动更快：冷启动不再逐台读钥匙串，改用本机保存的设备快照做快路，设备多、开机未解锁或凭据读得慢时进首页更快",
      "- 启动不再连着转两次加载：品牌动画退场后那段等设备表的加载纹去掉了，直接进首页",
    ].join("\n"),
  );
});

test("formatReleaseNoteExcerpt prefers Simplified Chinese even when English comes first", () => {
  const multilineBody = [
    "### English",
    "- Faster startup and lower memory usage.",
    "",
    "### zh-Hans",
    "- 启动速度提升，内存占用降低。",
    "- 修复了偶发的配置丢失问题。",
  ].join("\n");

  assert.equal(
    formatReleaseNoteExcerpt(multilineBody),
    "- 启动速度提升，内存占用降低。\n- 修复了偶发的配置丢失问题。",
  );
});

test("formatReleaseNoteExcerpt strips markdown syntax and keeps plain text safe", () => {
  const body = [
    "## What's Changed",
    "<!-- internal comment -->",
    "- **新增**：支持 `sync` 命令，详见 [更新文档](https://example.test/docs)",
    "- 修复 `<script>alert(1)</script>` 转义问题 ![badge](https://example.test/b.svg)",
  ].join("\n");

  const formatted = formatReleaseNoteExcerpt(body);
  assert.equal(
    formatted,
    [
      "What's Changed",
      "- 新增：支持 sync 命令，详见 更新文档",
      "- 修复 <script>alert(1)</script> 转义问题",
    ].join("\n"),
  );
});

test("truncateNotificationText avoids cutting English words mid-word and appends ellipsis", () => {
  const longEnglish = "Faster startup: cold starts use a locally saved device snapshot instead of reading the keychain on every launch for all devices.";
  const result = truncateNotificationText(longEnglish, 95);
  assert.ok(result.endsWith("…"));
  assert.ok(!result.endsWith("k…"));
  assert.ok(result.length <= 96);
});

test("release excerpts skip empty language sections and omit comment-only bodies", () => {
  assert.equal(formatReleaseNoteExcerpt("## English\n## zh-Hans\n- 修复错误\n## zh-Hant\n- 修復錯誤"), "- 修复错误");
  assert.equal(formatReleaseNoteExcerpt("<!-- internal comment -->"), "");
});

test("notification truncation keeps emoji intact at the length limit", () => {
  assert.equal(truncateNotificationText("修复😃问题", 3), "修复…");
  assert.equal(truncateNotificationText("修复😃问题", 4), "修复😃…");
});

test("parseNotificationBlocks separates paragraphs and bullet lists", () => {
  const blocks = parseNotificationBlocks("本次更新亮点\n- 启动更快\n- 修复崩溃\n\n感谢反馈");
  assert.deepEqual(blocks, [
    { type: "paragraph", text: "本次更新亮点" },
    { type: "list", items: ["启动更快", "修复崩溃"] },
    { type: "paragraph", text: "感谢反馈" },
  ]);
});
