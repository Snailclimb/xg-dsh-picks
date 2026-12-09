import type { ContributionLevel } from "./contributions";
import type { AvatarPreset } from "./profile";
import type { PublicProfileState } from "./public-profile";

export type PublicProfile = { name: string; image: string | null; avatarPreset?: AvatarPreset };

export const communityRequestUrlLimit = 4096;
export const commentOwnershipIdLimit = 100;

export const experienceLabels = { used: "用过", unused: "未用过" } as const;
export const reportLabels = { spam: "广告或垃圾信息", abuse: "攻击或不当内容", off_topic: "与插件无关", other: "其他" } as const;
export type Experience = keyof typeof experienceLabels;
export type ReportReason = keyof typeof reportLabels;

type VisibleComment = {
  id: string;
  body: string;
  experience: Experience | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  author: PublicProfile & { contributionLevel: ContributionLevel; profileHref?: string | null };
  rootId: string | null;
  replyTo: { id: string | null; name: string | null } | null;
  status: "visible";
};

type CommentPlaceholder = {
  id: string;
  rootId: null;
  status: "deleted" | "hidden";
};

export type Comment = VisibleComment;
export type CommentThread = (VisibleComment | CommentPlaceholder) & {
  replies: VisibleComment[];
  replyCount: number;
  nextReplyCursor: string | null;
};
export type ReplyPage = { replies: VisibleComment[]; nextCursor: string | null };
export type LocatedDiscussion = { thread: CommentThread; target: VisibleComment | null };

export type CommunityFeed = {
  rating: { average: number | null; count: number };
  comments: CommentThread[];
  visibleCount: number;
  nextCursor: string | null;
};

export type Viewer = PublicProfile & { id: string };
export type CommunityMe = {
  loginAvailable: boolean;
  viewer: Viewer | null;
  rating: number | null;
  ownedCommentIds: string[];
};

export type LoginProviders = { github: boolean; wechat: { name: string; qr: string } | null };
export type OwnProfile = PublicProfile & { nicknameReview?: { status: "pending" | "rejected" } };
export type AccountViewer = Viewer & OwnProfile & {
  contributionLevel: ContributionLevel;
  joinedAt: string;
  publicProfile: PublicProfileState;
};
export type AccountSession = {
  loginAvailable: boolean;
  loginProviders?: LoginProviders;
  loginMethods?: { github: boolean; wechat: boolean };
  viewer: AccountViewer | null;
  favoriteIds: string[];
};
export const accountTabs = ["notifications", "favorites", "ratings", "comments", "contributions", "profile"] as const;
export type AccountTab = (typeof accountTabs)[number];
export type LoginDestination =
  | { kind: "home"; directory: string; anchor: "" | "plugins" | "guide" | "top"; savedAfterLogin?: true }
  | { kind: "plugin"; pluginId: string; directory: string; section: "" | "reviews" | "comments"; discussion?: string; reply?: string }
  | { kind: "support"; anchor?: "requests" | "my-records" }
  | { kind: "account"; tab: AccountTab }
  | { kind: "feedback"; pluginId?: string; resume?: string; modal?: boolean; directory?: string };

export type ActivityRow = {
  pluginId: string;
  createdAt: string;
} & (
  | { kind: "favorite" }
  | { kind: "rating"; value: number }
  | { kind: "comment"; id: string; rootId: string | null; replyTo: string | null; status: "visible" | "hidden" | "deleted" | "pending" | "rejected"; summary: string | null }
);
export type ActivityPage = { rows: ActivityRow[]; nextCursor: string | null };

/**
 * Login redirects carry `login=failed` plus a provider or account error. A
 * suspended account gets a distinct, controlled message on every destination.
 */
export function loginFailureText(error: string | null | undefined, fallback = "登录已取消或失败。") {
  return error === "ACCOUNT_SUSPENDED" ? "该账号已停用，请联系管理员。" : fallback;
}

export function communityText(value: string) {
  return value.replace(/\r\n?/g, "\n").trim();
}

export function validCommunityText(value: string) {
  const length = Array.from(value).length;
  return length >= 2 && length <= 2000 && !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\p{Cs}]/u.test(value);
}
