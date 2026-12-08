"use client";

import { useRef, useState } from "react";
import { withWaitingFeedback } from "@/lib/waiting-feedback";
import { useFeedbackToast } from "./feedback-toast";

export function useCopy(success: string) {
  const toast = useFeedbackToast();
  const copying = useRef(false);
  const [state, setState] = useState<"idle" | "copying" | "waiting" | "copied" | "failed">("idle");

  async function copy(text: string) {
    if (copying.current) return;
    copying.current = true;
    setState("copying");
    try {
      await withWaitingFeedback(() => navigator.clipboard.writeText(text), () => setState("waiting"));
      setState("copied");
      toast(success);
      return true;
    } catch {
      setState("failed");
      return false;
    } finally {
      copying.current = false;
    }
  }

  return { copy, state, busy: state === "copying" || state === "waiting" };
}
