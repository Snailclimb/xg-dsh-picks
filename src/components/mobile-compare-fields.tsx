"use client";

import { useState } from "react";
import Link from "next/link";
import { PluginIcon } from "./plugin-icon";
import { Button } from "./ui/button";
import { DisclosureChevron } from "./ui/disclosure-chevron";

type ComparePluginSummary = {
  id: string;
  name: string;
  category: string;
  repositoryUrl: string;
};

type CompareRow = {
  label: string;
  values: string[];
};

function FieldValue({ label, value }: { label: string; value: string }) {
  if (value === "待确认") return <span className="tool-subtitle">{value}</span>;
  if (label === "安装命令") return <code className="comparison-command">{value}</code>;
  return <span>{value}</span>;
}

export function MobileCompareFields({ plugins, rows }: {
  plugins: ComparePluginSummary[];
  rows: CompareRow[];
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(rows.slice(0, 2).map(row => row.label)));
  const allOpen = rows.length > 0 && rows.every(row => expanded.has(row.label));

  function toggleAll() {
    setExpanded(allOpen ? new Set(rows.slice(0, 1).map(row => row.label)) : new Set(rows.map(row => row.label)));
  }

  function toggleOne(label: string, open: boolean) {
    setExpanded(current => {
      const next = new Set(current);
      if (open) next.add(label);
      else next.delete(label);
      return next;
    });
  }

  return (
    <div className="comparison-mobile">
      {rows.length > 1 && (
        <div className="comparison-mobile-toolbar">
          <Button variant="outline" aria-expanded={allOpen} onClick={toggleAll}>
            {allOpen ? "收起其余项" : "展开全部"}
            <DisclosureChevron />
          </Button>
        </div>
      )}
      {rows.map((row) => (
        <details
          className="field-comparison"
          key={row.label}
          open={expanded.has(row.label)}
          onToggle={(event) => toggleOne(row.label, event.currentTarget.open)}
        >
          <summary>{row.label}<DisclosureChevron /></summary>
          <dl>{plugins.map((plugin, i) => <div key={plugin.id}>
            <dt><PluginIcon id={plugin.id} category={plugin.category} repositoryUrl={plugin.repositoryUrl} size="inline" />
              <Link href={"/plugins/" + plugin.id}>{plugin.name}</Link></dt>
            <dd><FieldValue label={row.label} value={row.values[i]} /></dd>
          </div>)}</dl>
        </details>
      ))}
    </div>
  );
}
