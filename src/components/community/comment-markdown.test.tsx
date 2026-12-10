import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CommentMarkdown } from "./comment-markdown";

test("CommentMarkdown renders common Markdown syntax safely", () => {
  const html = renderToStaticMarkup(
    <CommentMarkdown
      text={[
        "# 标题降级",
        "",
        "包含 **粗体**、*斜体*、`code` 和 [文档](https://example.test/doc)。",
        "",
        "> 引用内容",
        "",
        "- 第一项",
        "- 第二项",
        "",
        "```ts",
        "const ok = true;",
        "```",
      ].join("\n")}
    />,
  );

  assert.doesNotMatch(html, /<h1[\s>]/);
  assert.match(html, /class="comment-md-heading"[^>]*><strong>标题降级<\/strong>/);
  assert.match(html, /<strong>粗体<\/strong>/);
  assert.match(html, /<em>斜体<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.test\/doc" target="_blank" rel="noopener noreferrer nofollow">文档<\/a>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<ul>\s*<li>第一项<\/li>\s*<li>第二项<\/li>\s*<\/ul>/);
  assert.match(html, /<pre><code[^>]*>const ok = true;\n?<\/code><\/pre>/);
});

test("CommentMarkdown strips raw HTML, unsafe links, and images", () => {
  const html = renderToStaticMarkup(
    <CommentMarkdown
      text={[
        "<script>alert(1)</script>",
        "[点击](javascript:alert(1))",
        "![图片说明](https://example.test/x.png)",
      ].join("\n\n")}
    />,
  );

  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.match(html, /<span>点击<\/span>/);
  assert.match(html, /<span>图片说明<\/span>/);
});
