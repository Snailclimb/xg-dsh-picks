"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type ToastTone = "success" | "error";
const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => {});

export function FeedbackToast({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<{ text: string; tone: ToastTone }>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback((text: string, tone: ToastTone = "success") => {
    clearTimeout(timer.current);
    setMessage({ text, tone });
    timer.current = setTimeout(() => setMessage(undefined), 4200);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return <ToastContext.Provider value={show}>
    {children}
    <div role={message?.tone === "error" ? "alert" : "status"} data-tone={message?.tone}
      className={message ? "feedback-toast" : "sr-only"}>{message?.text}</div>
  </ToastContext.Provider>;
}

export function useFeedbackToast() {
  return useContext(ToastContext);
}
