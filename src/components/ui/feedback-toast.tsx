"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

const ToastContext = createContext<(message: string) => void>(() => {});

export function FeedbackToast({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<{ text: string }>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback((text: string) => {
    clearTimeout(timer.current);
    setMessage({ text });
    timer.current = setTimeout(() => setMessage(undefined), 4200);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return <ToastContext.Provider value={show}>
    {children}
    <div role="status" className={message ? "feedback-toast" : "sr-only"}>{message?.text}</div>
  </ToastContext.Provider>;
}

export function useFeedbackToast() {
  return useContext(ToastContext);
}
