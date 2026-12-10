"use client";

import Markdown, { type Components } from "react-markdown";
import type { ReactNode } from "react";

const SAFE_URL = /^https?:\/\//i;

function HeadingAsStrong({ children }: { children?: ReactNode }) {
  return (
    <p className="comment-md-heading">
      <strong>{children}</strong>
    </p>
  );
}

const commentMarkdownComponents: Components = {
  h1: HeadingAsStrong,
  h2: HeadingAsStrong,
  h3: HeadingAsStrong,
  h4: HeadingAsStrong,
  h5: HeadingAsStrong,
  h6: HeadingAsStrong,
  a: ({ href, children }) => {
    if (!href || !SAFE_URL.test(href)) {
      return <span>{children}</span>;
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    );
  },
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
};

export function CommentMarkdown({ text, className }: { text: string; className?: string }) {
  const classes = ["comment-md", className].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      <Markdown skipHtml components={commentMarkdownComponents}>
        {text}
      </Markdown>
    </div>
  );
}
