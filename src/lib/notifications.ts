import type { Category } from "../data/catalog-types";

export type NotificationItem = {
  id: string;
  kind: "version" | "github_release" | "announcement" | "reply" | "comment" | "like";
  pluginId: string;
  pluginName: string;
  pluginCategory?: Category;
  pluginRepositoryUrl?: string;
  title?: string | null;
  text: string;
  sourceUrl?: string | null;
  createdAt: string;
  href: string | null;
  read: boolean;
};
export const notificationGroups = { all: "全部", updates: "插件更新", community: "社区互动" } as const;
export type NotificationGroup = keyof typeof notificationGroups;
export type NotificationPage = { counts: Record<NotificationGroup, number>; rows: NotificationItem[]; nextCursor: string | null; unread: number };
export type Engagement = { likes: number; liked: boolean; views: number };
