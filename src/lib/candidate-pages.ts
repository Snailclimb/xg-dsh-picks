import type { listCandidates } from "@/server/catalog/store";
import type { CandidateRepositoryMetrics } from "../../scripts/data/schema";

export type CandidateCardRow = {
  candidateId: string;
  repository: string;
  subpath?: string;
  avatarSrc?: string;
  repositoryMetrics: CandidateRepositoryMetrics | null;
  summary: string;
  reviewStatus: string;
  reviewedAt: string;
  pluginId: string;
  version?: number;
};

export function candidatePageKey(q: string, status: string, cursor: string) {
  return ["admin-candidates", q, status, cursor] as const;
}

export function toCandidateCardPage(page: Awaited<ReturnType<typeof listCandidates>>) {
  return {
    nextCursor: page.nextCursor,
    items: page.items.map(row => ({
      candidateId: row.candidateId,
      repository: row.identity.repositoryUrl ?? "待确认身份",
      subpath: row.identity.subpath,
      repositoryMetrics: row.repositoryMetrics,
      avatarSrc: row.avatarSrc,
      summary: row.summary,
      reviewStatus: row.status,
      reviewedAt: row.latest?.createdAt.slice(0, 10) ?? "",
      pluginId: row.pluginId ?? "",
      version: row.version,
    })),
  };
}

export type CandidateCardPage = ReturnType<typeof toCandidateCardPage>;
