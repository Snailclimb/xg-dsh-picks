export type Category = string;
export type Featured = string;

export type GitHubMetrics = { stars: number; forks?: number; openIssuesAndPullRequests?: number; openIssues?: number; countsCheckedAt?: string; pushedAt: string | null; lastSuccessAt: string; archived?: boolean };
export type NpmVersion = { version: string; publishedAt: string | null; lastSuccessAt: string };
type WeeklyCounts = { current: number; previous: number };
export type NpmDownloads = { weeks?: WeeklyCounts; priorWeeks?: (WeeklyCounts & { end: string })[]; count: number; start: string; end: string; lastSuccessAt: string };

export type Plugin = {
  id: string;
  name: string;
  author: string;
  repositoryUrl: string;
  subpath?: string;
  summary: string;
  shortDescription?: string;
  introImageUrl?: string;
  category: Category;
  tags: readonly [topic: string, context: string];
  aliases: readonly string[];
  platforms: string;
  cost: string;
  requirements: string;
  limitations: string;
  install?: { command: string; environment: string };
  featured?: Featured;
  infoSource: string;
  sourceDocUrl?: string;
  verification: "已收录";
  sourceCheckedAt: string;
  addedAt?: string;
  metrics: {
    github: GitHubMetrics | null;
    npm: {
      state: "confirmed" | "unknown" | "none" | "conflict";
      name: string | null;
      version: NpmVersion | null;
      downloads: NpmDownloads | null;
    };
  };
};

export type DirectoryPlugin = Pick<Plugin,
  "id" | "name" | "author" | "repositoryUrl" | "subpath" | "summary" | "shortDescription" | "category" | "tags" | "aliases" | "featured" | "addedAt"
> & {
  categoryLabel?: string;
  metrics: {
    github: Pick<GitHubMetrics, "stars" | "pushedAt" | "lastSuccessAt" | "archived"> | null;
    npm: { downloads: (Pick<NpmDownloads, "count" | "lastSuccessAt"> & { end?: string | null }) | null };
  };
};

export type Catalog = { schemaVersion: 1; generatedAt: string; plugins: Plugin[] };


export type DirectoryGroup = {
  id: string;
  name: string;
  kind: "suite" | "repository";
  publicationMode?: "suite" | "independent";
  parentPluginId?: string;
  memberIds: readonly string[];
  standaloneIds?: readonly string[];
  reason?: string;
};
