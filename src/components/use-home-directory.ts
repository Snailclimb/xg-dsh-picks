"use client";

import { useEffect, useRef, useState } from "react";
import type { HomeDirectory, HomePreview } from "@/lib/home-directory";

// Keep a snapshot only in this mounted page. Every new search, filter or return
// to the tab validates it against the currently published directory.
export function useHomeDirectory(preview: HomePreview, search: string) {
  const previous = useRef<{ data: HomeDirectory; etag: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    preview: HomePreview; search: string; attempt: number; data?: HomeDirectory; failed?: boolean;
  }>();
  const retry = () => setAttempt(value => value + 1);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") retry(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) retry(); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", restored);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const cached = previous.current;
      const response = await fetch("/api/catalog/directory", {
        cache: "no-store", credentials: "omit", signal: controller.signal,
        headers: cached?.etag ? { "If-None-Match": cached.etag } : undefined,
      });
      if (response.status !== 304 && !response.ok) throw new Error("Directory unavailable");
      const snapshot = response.status === 304 && cached ? cached : {
        data: await response.json() as HomeDirectory, etag: response.headers.get("etag"),
      };
      if (controller.signal.aborted) return;
      previous.current = snapshot;
      setResult({ preview, search, attempt, data: snapshot.data });
    }
    load().catch(() => {
      if (!controller.signal.aborted) setResult({ preview, search, attempt, data: previous.current?.data, failed: true });
    });
    return () => controller.abort();
  }, [preview, search, attempt]);
  const current = result?.preview === preview && result.search === search && result.attempt === attempt ? result : undefined;
  return {
    data: result?.preview === preview ? result.data : undefined,
    validated: Boolean(current?.data && !current.failed), failed: Boolean(current?.failed), retry,
  };
}
