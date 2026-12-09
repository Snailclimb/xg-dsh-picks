import type { PublicProfile } from "./community";

export type ListEntry = { pluginId: string; note: string };
export type PluginList = {
  id: string;
  title: string;
  entries: ListEntry[];
  revision: number;
  shareToken: string | null;
  listedOnProfile: boolean;
};
export type SharedPluginList = PluginList & {
  curator: (PublicProfile & { profileHref: string }) | null;
};
export type ListLibrary = { lists: PluginList[]; names: Record<string, string>; favorites: string[] };
export const maxListEntries = 30;
export const maxNoteLength = 100;
