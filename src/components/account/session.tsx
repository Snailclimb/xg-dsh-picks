"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { refreshEngagement } from "../community/engagement-queries";
import { refreshActivity, type HistoryTab } from "./activity-queries";
import { refreshNotifications } from "./notification-queries";
import { usePathname } from "next/navigation";
import { accountTabs, type AccountSession, type AccountTab, type LoginDestination, type OwnProfile } from "@/lib/community";
import type { ProfileUpdate } from "@/lib/profile";
import type { PublicProfileState } from "@/lib/public-profile";
import { communityRequest, mutation, RequestError } from "../community/client";
import { watchSessionActivity } from "../session-activity";

type SessionState = { status: "loading" } | { status: "failed" } | { status: "ready"; data: AccountSession };
type SessionContext = {
  session: SessionState;
  refresh: () => Promise<void>;
  favoriteIds: ReadonlySet<string>;
  saving: boolean;
  changeFavorite: (id: string, saved: boolean) => Promise<boolean>;
  importLocal: (ids: string[]) => Promise<void>;
  changeProfile: (id: string, changes: ProfileUpdate) => Promise<OwnProfile>;
  changePublicProfile: (id: string, input: { enabled?: boolean; showFavorites?: boolean }) => Promise<PublicProfileState>;
  signOut: () => Promise<void>;
  notifyDirectoryRating: () => void;
  notifyEngagement: (kind: "plugin" | "comment", id: string, userId: string) => void;
  notifyFeedbackChange: (userId: string) => void;
  notifyListChange: () => void;
  notifyActivityChange: (userId: string, tab: HistoryTab) => void;
  notifyNotificationsRead: (userId: string, readIds?: string[]) => Promise<void>;
};
const Context = createContext<SessionContext | null>(null);
const empty = new Set<string>();
const channel = "dsh-picks:account-changed";
export const listsChangedEvent = "dsh-picks:lists-changed";
export const favoritesChangedEvent = "dsh-picks:favorites-changed";

async function syncFeedback(client: QueryClient, userId: string) {
  const filter = { queryKey: ["private", userId, "feedback"] };
  await client.cancelQueries(filter);
  await client.invalidateQueries(filter);
}

async function syncDirectoryRatings(client: QueryClient) {
  const filter = { queryKey: ["directory-ratings"] };
  await client.cancelQueries(filter);
  await client.invalidateQueries(filter);
}

function notifyFavoriteLists() {
  window.dispatchEvent(new Event(favoritesChangedEvent));
}

export function accountTab(search: string): AccountTab {
  const value = new URLSearchParams(search).get("tab");
  return accountTabs.find(tab => tab === value) ?? "favorites";
}

export type LoginProvider = "github";
const loginEndpoints: Record<LoginProvider, { path: string; origin: string | null; pathname?: string }> = {
  github: { path: "/api/auth/sign-in/github", origin: "https://github.com", pathname: "/login/oauth/authorize" },
};

const loginDestinationKey = "dsh-picks:last-login-destination";

export function readLastLoginDestination(): LoginDestination {
  const fallback: LoginDestination = { kind: "home", directory: "", anchor: "" };
  try {
    const raw = sessionStorage.getItem(loginDestinationKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LoginDestination>;
    if (parsed && typeof parsed.kind === "string") return parsed as LoginDestination;
  } catch {
    // Storage may be unavailable.
  }
  return fallback;
}

export async function startLogin(destination: LoginDestination, provider: LoginProvider = "github", beforeRedirect?: () => void) {
  const config = loginEndpoints[provider];
  const result = await communityRequest<{ url: string }>(config.path, mutation("POST", destination));
  const url = new URL(result.url);
  if ((config.origin && url.origin !== config.origin) || (config.pathname && url.pathname !== config.pathname)) throw new Error("Invalid login destination");
  try { sessionStorage.setItem(loginDestinationKey, JSON.stringify(destination)); } catch { /* Storage may be unavailable. */ }
  beforeRedirect?.();
  window.location.assign(url.href);
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const version = useRef(0);
  const transport = useRef<BroadcastChannel | null>(null);
  const refreshQueued = useRef(false);
  const pathname = usePathname();
  const adminRoute = pathname?.startsWith("/admin") ?? false;

  const [queryClient] = useState(() => new QueryClient());

  const refresh = useCallback(async () => {
    const requestVersion = ++version.current;
    try {
      const data = await communityRequest<AccountSession>("/api/account/session");
      if (requestVersion === version.current) setSession({ status: "ready", data });
    } catch {
      if (requestVersion === version.current) setSession({ status: "failed" });
    }
  }, []);

  useEffect(() => {
    if (adminRoute) return;
    const currentVersion = version;
    const update = (identityChanged = false) => {
      // A background check can keep the current UI mounted. An explicit
      // session change invalidates private state before the new read finishes.
      if (identityChanged) setSession({ status: "loading" });
      if (running.current) {
        if (identityChanged) ++version.current;
        refreshQueued.current = true;
        return;
      }
      void refresh();
    };
    const stopWatching = watchSessionActivity(update);
    void Promise.resolve().then(refresh);
    const bus = typeof BroadcastChannel === "function" ? new BroadcastChannel(channel) : null;
    transport.current = bus;
    bus?.addEventListener("message", event => {
      if (event.data?.type === "engagement") {
        const { kind, id, userId } = event.data;
        if ((kind === "plugin" || kind === "comment") && typeof id === "string" && typeof userId === "string") {
          void refreshEngagement(queryClient, { kind, id, userId });
        }
        return;
      }
      if (event.data === "directory-ratings") {
        void syncDirectoryRatings(queryClient);
        return;
      }
      if (event.data?.type === "feedback" && typeof event.data.userId === "string") {
        void syncFeedback(queryClient, event.data.userId);
        return;
      }
      if (event.data?.type === "favorites") {
        update();
        notifyFavoriteLists();
        void refreshActivity(queryClient, event.data.userId, "favorites");
        return;
      }
      if (event.data?.type === "activity") {
        const { userId, tab } = event.data;
        if (typeof userId === "string" && (tab === "comments" || tab === "ratings")) void refreshActivity(queryClient, userId, tab);
        return;
      }
      if (event.data?.type === "notifications-read") {
        if (typeof event.data.userId === "string") void refreshNotifications(queryClient, event.data.userId, event.data.readIds);
        return;
      }
      if (event.data === "lists") {
        window.dispatchEvent(new Event(listsChangedEvent));
        return;
      }
      update(event.data === "session");
      if (event.data === "favorites") notifyFavoriteLists();
    });
    return () => {
      ++currentVersion.current;
      bus?.close();
      transport.current = null;
      stopWatching();
    };
  }, [refresh, adminRoute, queryClient]);

  async function run<T>(action: () => Promise<T>) {
    if (running.current) throw new Error("Operation in progress");
    running.current = true;
    setSaving(true);
    ++version.current;
    try {
      return await action();
    } catch (error) {
      if (error instanceof RequestError && [401, 409].includes(error.status)) {
        setSession({ status: "loading" });
        await refresh();
      }
      throw error;
    } finally {
      running.current = false;
      setSaving(false);
      if (refreshQueued.current) {
        refreshQueued.current = false;
        void refresh();
      }
    }
  }

  const displayed: SessionState = adminRoute
    ? { status: "ready", data: { loginAvailable: false, viewer: null, favoriteIds: [] } }
    : session;
  const viewer = displayed.status === "ready" ? displayed.data.viewer : null;
  const viewerId = viewer?.id;
  useEffect(() => {
    if (viewerId) return () => {
      const filter = { queryKey: ["private", viewerId] };
      void queryClient.cancelQueries(filter);
      queryClient.removeQueries(filter);
    };
  }, [queryClient, viewerId]);
  const favoriteIds = displayed.status === "ready" && viewer ? new Set(displayed.data.favoriteIds) : empty;

  async function changeFavorite(id: string, saved: boolean) {
    if (session.status !== "ready" || !viewer) throw new Error("Sign in required");
    await run(async () => {
      const { favoriteIds } = await communityRequest<AccountSession>("/api/account/favorites/" + encodeURIComponent(id),
        accountMutation("PUT", viewer.id, { saved }));
      setSession(current => current.status === "ready" && current.data.viewer?.id === viewer.id
        ? { ...current, data: { ...current.data, favoriteIds } } : current);
      notifyFavoriteLists();
      void refreshActivity(queryClient, viewer.id, "favorites");
      transport.current?.postMessage({ type: "favorites", userId: viewer.id });
    });
    return true;
  }

  async function importLocal(ids: string[]) {
    if (!viewer) throw new Error("Sign in required");
    await run(async () => {
      const { favoriteIds } = await communityRequest<AccountSession>("/api/account/favorites/import",
        accountMutation("POST", viewer.id, { ids }));
      setSession(current => current.status === "ready" && current.data.viewer?.id === viewer.id
        ? { ...current, data: { ...current.data, favoriteIds } } : current);
      notifyFavoriteLists();
      void refreshActivity(queryClient, viewer.id, "favorites");
      transport.current?.postMessage({ type: "favorites", userId: viewer.id });
    });
  }

  async function signOut() {
    if (!viewer || session.status !== "ready") return;
    await run(async () => {
      await communityRequest("/api/auth/sign-out", accountMutation("POST", viewer.id, {}));
      clearAccountDrafts(viewer.id);
      setSession({ status: "ready", data: { ...session.data, viewer: null, favoriteIds: [] } });
      transport.current?.postMessage("session");
    });
  }

  async function changeProfile(id: string, changes: ProfileUpdate) {
    return run(async () => {
      const profile = await communityRequest<OwnProfile>("/api/account/profile", accountMutation("PATCH", id, changes));
      setSession(current => current.status === "ready" && current.data.viewer?.id === id
        ? { ...current, data: { ...current.data, viewer: { ...current.data.viewer, ...profile, nicknameReview: profile.nicknameReview, avatarPreset: profile.avatarPreset } } }
        : current);
      transport.current?.postMessage("profile");
      return profile;
    });
  }

  async function changePublicProfile(id: string, input: { enabled?: boolean; showFavorites?: boolean }) {
    return run(async () => {
      const publicProfile = await communityRequest<PublicProfileState>("/api/account/public-profile", accountMutation("PATCH", id, input));
      setSession(current => current.status === "ready" && current.data.viewer?.id === id
        ? { ...current, data: { ...current.data, viewer: { ...current.data.viewer, publicProfile } } }
        : current);
      transport.current?.postMessage("profile");
      return publicProfile;
    });
  }

  function notifyEngagement(kind: "plugin" | "comment", id: string, userId: string) {
    // The write may finish after navigation has closed the public page's listener.
    const bus = transport.current ?? (typeof BroadcastChannel === "function" ? new BroadcastChannel(channel) : null);
    bus?.postMessage({ type: "engagement", kind, id, userId });
    if (bus !== transport.current) bus?.close();
  }

  function notifyFeedbackChange(userId: string) {
    transport.current?.postMessage({ type: "feedback", userId });
    void syncFeedback(queryClient, userId);
  }

  function notifyListChange() {
    window.dispatchEvent(new Event(listsChangedEvent));
    transport.current?.postMessage("lists");
  }

  function notifyActivityChange(userId: string, tab: HistoryTab) {
    transport.current?.postMessage({ type: "activity", userId, tab });
    void refreshActivity(queryClient, userId, tab);
  }

  async function notifyNotificationsRead(userId: string, readIds?: string[]) {
    transport.current?.postMessage({ type: "notifications-read", userId, readIds });
    await refreshNotifications(queryClient, userId, readIds);
  }

  return <QueryClientProvider client={queryClient}>
    <Context.Provider value={{ session: displayed, refresh, favoriteIds, saving, changeFavorite, importLocal, changeProfile, changePublicProfile,
      notifyEngagement,
      signOut, notifyDirectoryRating: () => transport.current?.postMessage("directory-ratings"), notifyFeedbackChange, notifyListChange, notifyActivityChange, notifyNotificationsRead }}>{children}</Context.Provider>
  </QueryClientProvider>;
}

export function useAccount() {
  const value = useContext(Context);
  if (!value) throw new Error("AccountProvider is required");
  return value;
}

export function accountMutation(method: string, userId: string, body?: object, key?: string): RequestInit {
  const init = mutation(method, body, key);
  const headers = new Headers(init.headers);
  headers.set("X-Account-Id", userId);
  return { ...init, headers };
}

function clearAccountDrafts(id: string) {
  try {
    const prefix = "dsh-picks:comment-draft:" + id + ":";
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage may be unavailable.
  }
}
