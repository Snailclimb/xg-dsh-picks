"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useFeedbackToast } from "@/components/ui/feedback-toast";
import { adminApi, errorText } from "./api";

export function CategoryDraftForm({ id, name, category, version, categories }: {
  id: string;
  name: string;
  category: string;
  version: number;
  categories: readonly { id: string; label: string }[];
}) {
  const router = useRouter();
  const toast = useFeedbackToast();
  const [target, setTarget] = useState(category);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const destination = categories.find(item => item.id === target);
    if (busy || !destination || destination.id === category) return;
    setError("");
    setBusy(true);
    try {
      await adminApi("PATCH", `/admin/api/plugins/${encodeURIComponent(id)}/draft`, {
        version,
        fields: { category: destination.id },
        status: "editing",
      });
      toast(`已保存 ${name} 的分类草稿，发布后归入「${destination.label}」。`);
      router.refresh();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }

  return <form className="admin-category-form" onSubmit={save}>
    <select aria-label={`调整 ${name} 的分类`} value={target} onChange={event => setTarget(event.target.value)} disabled={busy}>
      {!categories.some(item => item.id === category) && <option value={category} disabled>{category ? "待迁移分类" : "未归类"}</option>}
      {categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select>
    <button type="submit" className="admin-filter-button" disabled={busy || !target || target === category}>
      {busy ? "保存中…" : "保存草稿"}
    </button>
    {error && <p role="alert" className="admin-form-error">{error}</p>}
  </form>;
}
