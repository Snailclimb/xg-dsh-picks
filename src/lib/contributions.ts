export const contributionLevels = {
  1: "新成员",
  2: "贡献者",
  3: "活跃贡献者",
  4: "资深贡献者",
} as const;

export type ContributionLevel = keyof typeof contributionLevels;

export const activeContributionMinimum = { records: 3, plugins: 2 } as const;

export const contributionKinds = ["submission", "correction", "problem_report", "usage_experience"] as const;
export type ContributionKind = (typeof contributionKinds)[number];

export const contributionLabels: Record<ContributionKind, string> = {
  submission: "新插件收录",
  correction: "资料纠错",
  problem_report: "可复现的问题报告",
  usage_experience: "使用经验",
};

export type ContributionPage = {
  rows: {
    id: string;
    kind: ContributionKind;
    acceptedAt: string;
    plugin: { id: string; name: string } | null;
  }[];
  nextCursor: string | null;
};
