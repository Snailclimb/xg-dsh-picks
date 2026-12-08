"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function LogoutButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();

  async function signOut() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/admin/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error("logout failed");
      router.replace("/admin/login");
      router.refresh();
    } catch {
      setError("退出未完成，请重试。");
      setBusy(false);
    }
  }

  return (
    <>
      {error ? <span className="admin-bad" role="alert">{error}</span> : null}
      <Button type="button" variant="outline" className="admin-logout-button" aria-label="退出后台" title="退出后台" onClick={signOut} waiting={busy}>
        退出
      </Button>
    </>
  );
}
