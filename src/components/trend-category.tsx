"use client";

import { useRouter } from "next/navigation";

export function TrendCategory({ category, options }: { category: string; options: { id: string; label: string }[] }) {
  const router = useRouter();
  return <label className="trend-category"><span className="sr-only">任务分类</span>
    <select value={category} onChange={event => {
      const value = event.currentTarget.value;
      router.push(value ? "/trending?category=" + encodeURIComponent(value) : "/trending", { scroll: false });
    }}><option value="">全部分类</option>{options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>
  </label>;
}
