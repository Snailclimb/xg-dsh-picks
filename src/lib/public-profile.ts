import type { Experience, PublicProfile } from "./community";
import type { ContributionKind, ContributionLevel } from "./contributions";

export type PublicProfileState = {
  enabled: boolean;
  publicId: string | null;
  href: string | null;
  showFavorites: boolean;
};

export type PublicProfileActivityItem = {
  id: string;
  at: string;
  plugin: { id: string; name: string };
  href: string;
} & (
  | { kind: "contribution"; contributionKind: ContributionKind }
  | { kind: "comment"; body: string; experience: Experience | null; isReply: boolean }
);

export type PublicProfileActivityPage = {
  items: PublicProfileActivityItem[];
  nextCursor: string | null;
};

export type PublicProfileListSummary = {
  id: string;
  title: string;
  shareToken: string;
  href: string;
  count: number;
  previewPlugins: { id: string; name: string }[];
};

export type PublicProfileFavoriteItem = {
  pluginId: string;
  name: string;
  summary: string;
  category: string;
  author: string;
  repositoryUrl: string;
  savedAt: string;
};

export type PublicProfileFavoritePage = {
  items: PublicProfileFavoriteItem[];
  nextCursor: string | null;
};

export type PublicProfilePageData = {
  publicId: string;
  profile: PublicProfile;
  contributionLevel: ContributionLevel;
  joinedAt: string;
  stats: {
    contributions: number;
    comments: number;
    lists: number;
    favorites?: number;
  };
  activity: PublicProfileActivityPage;
  lists: PublicProfileListSummary[];
  favorites: PublicProfileFavoritePage | null;
};

const publicIdPattern = /^[A-Za-z0-9_-]{16,40}$/;

export function isValidPublicId(value: string) {
  return publicIdPattern.test(value);
}

export function publicProfileHref(publicId: string) {
  return `/u/${publicId}`;
}
