"use client";

import { useSyncExternalStore, useState } from "react";
import { favoritesSnapshot, validFavorites } from "@/lib/favorites";
import { messageFor } from "../community/client";
import { Button } from "../ui/button";
import { useFeedbackToast } from "../ui/feedback-toast";
import { useAccount } from "./session";

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  return () => window.removeEventListener("storage", update);
}

export function ImportFavorites({ knownPlugins }: { knownPlugins: Record<string, string> }) {
  const raw = useSyncExternalStore(subscribe, favoritesSnapshot, () => "[]");
  const { favoriteIds, importLocal, saving } = useAccount();
  const [problem, setProblem] = useState("");
  const toast = useFeedbackToast();
  const pending = [...new Set([...validFavorites(raw)].filter(id => Object.hasOwn(knownPlugins, id)).map(id => knownPlugins[id]))]
    .filter(id => !favoriteIds.has(id));
  if (!pending.length) return null;

  return <div className="import-favorites">
    <Button variant="outline" disabled={saving} onClick={async () => {
      setProblem("");
      try {
        await importLocal(pending);
        toast("已导入本机收藏");
      } catch (error) {
        setProblem(messageFor(error));
      }
    }}>导入本机的 {pending.length} 个收藏</Button>
    {problem && <p role="alert" className="inline-problem">{problem}</p>}
  </div>;
}
