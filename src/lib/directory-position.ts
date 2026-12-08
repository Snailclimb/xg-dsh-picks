import { directoryQuery } from "./plugin-links";

type DirectoryPosition = { search: string; top: number; openGroup?: string };

const key = "dsh-picks:directory-position";
const loginKey = "dsh-picks:directory-login-position";
let pendingReturn: DirectoryPosition | undefined;

function saveHistoryPosition(position: DirectoryPosition) {
  window.history.replaceState({ ...window.history.state, [key]: position }, "");
}

export function rememberDirectoryPosition(openGroup?: string, reason: "detail" | "login" = "detail") {
  const position = { search: directoryQuery(window.location.search), top: window.scrollY, openGroup };
  if (reason === "detail") saveHistoryPosition(position);
  try {
    window.sessionStorage.setItem(reason === "login" ? loginKey : key, JSON.stringify(position));
  } catch {
    // The history entry still supports the browser's back button.
  }
}

export function prepareDirectoryReturn(search: string, reason: "detail" | "login" = "detail") {
  try {
    const raw = window.sessionStorage.getItem(reason === "login" ? loginKey : key);
    if (reason === "login") window.sessionStorage.removeItem(loginKey);
    const saved: Partial<DirectoryPosition> | null = JSON.parse(raw ?? "null");
    if (!saved || saved.search !== directoryQuery(search) ||
        typeof saved.top !== "number" || !Number.isFinite(saved.top) || saved.top < 0) return false;
    pendingReturn = { search: saved.search, top: saved.top,
      openGroup: typeof saved.openGroup === "string" ? saved.openGroup : undefined };
    return true;
  } catch {
    return false;
  }
}

export function directoryPositionSnapshot(): DirectoryPosition | null {
  return pendingReturn ?? window.history.state?.[key] ?? null;
}

export function restoreDirectoryPosition(position: DirectoryPosition) {
  if (pendingReturn === position) {
    saveHistoryPosition(position);
    pendingReturn = undefined;
  }
  window.scrollTo({ top: position.top, behavior: "instant" });
}
