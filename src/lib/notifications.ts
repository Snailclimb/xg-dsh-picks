import type { Category } from "../data/catalog-types";

export type NotificationItem = {
  id: string;
  kind: "reply" | "comment" | "like";
  pluginId: string;
  pluginName: string;
  pluginCategory?: Category;
  pluginRepositoryUrl?: string;
  text: string;
  createdAt: string;
  href: string;
  read: boolean;
};
export type NotificationPage = { total: number; rows: NotificationItem[]; nextCursor: string | null; unread: number };
export type Engagement = { likes: number; liked: boolean; views: number };
