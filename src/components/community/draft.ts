"use client";

import { useState } from "react";
import { emptyDraft, type Draft } from "./comment-form";

export function draftKey(identity: string, pluginId: string, target?: string) {
  return "dsh-picks:comment-draft:" + identity + ":" + pluginId + ":" + (target ?? "root");
}

function read(key: string): Draft | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (typeof value?.body === "string" && value.body.length <= 4000) {
      return { body: value.body, experience: null };
    }
  } catch {
    // Storage may be unavailable.
  }
  return null;
}

export function useDraft(identity: string, pluginId: string, target?: string) {
  const key = draftKey(identity, pluginId, target);
  const [draft, setDraft] = useState(() => {
    if (typeof window === "undefined") return emptyDraft;
    return read(key) ?? emptyDraft;
  });

  function change(next: Draft) {
    setDraft(next);
    try {
      if (next.body) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch {
      // The form keeps its active draft.
    }
  }

  return [draft, change] as const;
}

export function recoverDraft(pluginId: string, userId: string, target?: string) {
  const key = draftKey(userId, pluginId, target);
  const anonymous = draftKey("anonymous", pluginId, target);
  const legacy = target ? null : "dsh-picks:comment-draft:" + pluginId;
  try {
    if (!read(key)) {
      const from = read(anonymous) ? anonymous : legacy;
      const draft = from && read(from);
      if (draft) {
        sessionStorage.setItem(key, JSON.stringify(draft));
        sessionStorage.removeItem(from);
      }
    }
  } catch {
    // Keep the source draft if migration cannot be persisted.
  }
}
