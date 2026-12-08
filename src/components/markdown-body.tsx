import Markdown from "react-markdown";

export default function MarkdownBody({ body, className, headingLevel = "h2" }: {
  body: string;
  className: string;
  headingLevel?: "h2" | "h3";
}) {
  return <div className={`markdown-body ${className}`}>
    <Markdown skipHtml components={{
      h1: headingLevel,
      h2: headingLevel,
      a: ({ href, title, children }) => href ? <a href={href} title={title}>{children}</a> : children,
      img: ({ alt }) => alt || null,
    }}>
      {body}
    </Markdown>
  </div>;
}
