"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

declare global {
  interface Window {
    _hmt?: { push(command: [string, string | boolean]): unknown };
  }
}

const publicPage = /^\/(?:(?:plugins\/[^/]+|authors\/[^/]+|trending|compare|guide|faq)\/?)?$/;

export function BaiduAnalytics() {
  const pathname = usePathname();
  const previousPage = useRef<string | null>(null);

  useEffect(() => {
    const siteId = process.env.NEXT_PUBLIC_BAIDU_SITE_ID;
    if (!siteId || !/^[a-f0-9]{32}$/i.test(siteId)) return;
    if (process.env.NODE_ENV !== "production" || location.origin !== "https://dshnav.com") return;

    if (!publicPage.test(pathname)) {
      if (previousPage.current !== null) window._hmt?.push(["_setAutoTracking", false]);
      previousPage.current = null;
      return;
    }
    if (previousPage.current === pathname) return;

    const queue: NonNullable<Window["_hmt"]> = window._hmt ??= [];
    if (!document.getElementById("baidu-tongji")) {
      queue.push(["_setAutoPageview", false]);
      const script = document.createElement("script");
      script.id = "baidu-tongji";
      script.async = true;
      script.src = "https://hm.baidu.com/hm.js?" + siteId;
      document.head.appendChild(script);
    }
    if (previousPage.current === null) queue.push(["_setAutoTracking", true]);
    queue.push(["_trackPageview", pathname]);
    previousPage.current = pathname;
  }, [pathname]);

  return null;
}
