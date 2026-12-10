import Link from "next/link";
import type { ReactNode } from "react";

type Tone = "neutral" | "info" | "success" | "warning" | "danger";

export function AdminBadge({ tone = "neutral", dot, children }: {
  tone?: Tone; dot?: boolean; children: ReactNode;
}) {
  return <span className="admin-badge" data-tone={tone}>
    {dot && <span className="admin-badge-dot" aria-hidden="true" />}{children}
  </span>;
}

export function AdminSubNav({ label, items, compact = false }: {
  label: string;
  items: { href: string; label: string; current: boolean; count?: number | null }[];
  compact?: boolean;
}) {
  return <nav className={compact ? "admin-quick-filter" : "admin-subnav"} aria-label={label}>
    {items.map(item => <Link key={item.href} href={item.href} aria-current={item.current ? "page" : undefined}>
      {item.label}{item.count != null && item.count > 0 && <span className="admin-count">{item.count}</span>}
    </Link>)}
  </nav>;
}

export function AdminQuickPhrases({ phrases, disabled, onPick }: {
  phrases: readonly string[]; disabled: boolean; onPick: (phrase: string) => void;
}) {
  return <div className="admin-phrases" role="group" aria-label="插入常用短语">
    {phrases.map(phrase => <button type="button" key={phrase} disabled={disabled} onClick={() => onPick(phrase)}>
      {phrase}
    </button>)}
  </div>;
}
