"use client";

import { useState } from "react";
import { messageFor } from "../community/client";
import { useFeedbackToast } from "../ui/feedback-toast";
import { useAccount } from "./session";

export function useFavoriteAction() {
  const account = useAccount();
  const owner = account.session.status === "ready" ? account.session.data.viewer?.id ?? null : null;
  const toast = useFeedbackToast();
  const [failure, setFailure] = useState<{ owner: string; id: string; saved: boolean }>();
  const activeFailure = failure?.owner === owner ? failure : undefined;

  async function setFavorite(id: string, saved: boolean, name?: string) {
    if (!owner) return false;
    try {
      const persisted = await account.changeFavorite(id, saved);
      if (!persisted) {
        setFailure({ owner, id, saved });
        return true;
      }
      setFailure(undefined);
      toast((saved ? "已收藏" : "已取消收藏") + (name ? " " + name : ""));
      return true;
    } catch {
      setFailure({ owner, id, saved });
      return false;
    }
  }

  const retry = activeFailure ? () => { void setFavorite(activeFailure.id, activeFailure.saved); } : undefined;

  return {
    setFavorite, retry,
    problem: activeFailure ? messageFor(null) : undefined,
    ready: account.session.status === "ready" && !account.saving,
  };
}
