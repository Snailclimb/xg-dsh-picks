"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import {
  DEFAULT_THEME_ACCENT,
  DEFAULT_THEME_MODE,
  THEME_ACCENT_KEY,
  THEME_MODE_KEY,
  isThemeAccent,
  isThemeMode,
  resolveThemeMode,
  type ResolvedThemeMode,
  type ThemeAccent,
  type ThemeMode,
} from "@/lib/theme";

type ThemeSnapshot = {
  mode: ThemeMode;
  resolvedMode: ResolvedThemeMode;
  accent: ThemeAccent;
  ready: boolean;
};

type ThemeContextValue = ThemeSnapshot & {
  setMode: (mode: ThemeMode) => void;
  setAccent: (accent: ThemeAccent) => void;
};

const THEME_EVENT = "dsh-theme-change";

const SERVER_SNAPSHOT: ThemeSnapshot = {
  mode: DEFAULT_THEME_MODE,
  resolvedMode: "light",
  accent: DEFAULT_THEME_ACCENT,
  ready: false,
};

let cachedClientSnapshot: ThemeSnapshot = {
  mode: DEFAULT_THEME_MODE,
  resolvedMode: "light",
  accent: DEFAULT_THEME_ACCENT,
  ready: true,
};

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage failures in restricted browsing contexts.
  }
}

function readClientSnapshot(): ThemeSnapshot {
  const rawMode = readStorage(THEME_MODE_KEY);
  const rawAccent = readStorage(THEME_ACCENT_KEY);
  const mode: ThemeMode = isThemeMode(rawMode) ? rawMode : DEFAULT_THEME_MODE;
  const accent: ThemeAccent = isThemeAccent(rawAccent) ? rawAccent : DEFAULT_THEME_ACCENT;
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolvedMode = resolveThemeMode(mode, prefersDark);

  if (
    cachedClientSnapshot.ready &&
    cachedClientSnapshot.mode === mode &&
    cachedClientSnapshot.resolvedMode === resolvedMode &&
    cachedClientSnapshot.accent === accent
  ) {
    return cachedClientSnapshot;
  }

  cachedClientSnapshot = { mode, resolvedMode, accent, ready: true };
  return cachedClientSnapshot;
}

function subscribeTheme(onStoreChange: () => void): () => void {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THEME_MODE_KEY || event.key === THEME_ACCENT_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(THEME_EVENT, onStoreChange);
  media.addEventListener("change", onStoreChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(THEME_EVENT, onStoreChange);
    media.removeEventListener("change", onStoreChange);
  };
}

function isAdminPath(pathname: string | null): boolean {
  return pathname === "/admin" || Boolean(pathname?.startsWith("/admin/"));
}

function applyDocumentTheme(resolvedMode: ResolvedThemeMode, accent: ThemeAccent, admin: boolean) {
  const root = document.documentElement;
  if (admin) {
    root.classList.remove("dark");
    root.removeAttribute("data-accent");
    return;
  }
  root.classList.toggle("dark", resolvedMode === "dark");
  if (accent === DEFAULT_THEME_ACCENT) {
    root.removeAttribute("data-accent");
  } else {
    root.setAttribute("data-accent", accent);
  }
}

const ThemeContext = createContext<ThemeContextValue>({
  ...SERVER_SNAPSHOT,
  setMode: () => {},
  setAccent: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const snapshot = useSyncExternalStore(subscribeTheme, readClientSnapshot, () => SERVER_SNAPSHOT);
  const admin = isAdminPath(pathname);

  useEffect(() => {
    if (!snapshot.ready) return;
    applyDocumentTheme(snapshot.resolvedMode, snapshot.accent, admin);
  }, [snapshot.ready, snapshot.resolvedMode, snapshot.accent, admin]);

  const setMode = useCallback((nextMode: ThemeMode) => {
    writeStorage(THEME_MODE_KEY, nextMode);
    const next = readClientSnapshot();
    applyDocumentTheme(next.resolvedMode, next.accent, isAdminPath(window.location.pathname));
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  const setAccent = useCallback((nextAccent: ThemeAccent) => {
    writeStorage(THEME_ACCENT_KEY, nextAccent);
    const next = readClientSnapshot();
    applyDocumentTheme(next.resolvedMode, next.accent, isAdminPath(window.location.pathname));
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ ...snapshot, setMode, setAccent }),
    [snapshot, setMode, setAccent],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
