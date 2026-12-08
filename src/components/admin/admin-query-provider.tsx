"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { watchSessionActivity } from "../session-activity";
import { useEffect, useState, type ReactNode } from "react";

// Keep appended pages available when Next restores a list route on browser back.
export function AdminQueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  useEffect(() => {
    const check = () => {
      void fetch("/admin/api/session", { cache: "no-store" }).catch(() => {});
    };
    check();
    return watchSessionActivity(check);
  }, []);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
