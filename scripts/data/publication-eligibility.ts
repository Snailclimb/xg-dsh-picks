import config from "./config.json";
import type { Editorial, Observations } from "./schema";

/** Applies to the entire proposed release, including manual and existing entries. */
export function publicationEligibilityProblems(entries: readonly Editorial[], snapshot: Observations) {
  return entries.filter(entry => entry.publicationStatus === "published").flatMap(entry => {
    const sample = snapshot.repositories[String(entry.mapping.repoId)]?.repository;
    const path = `plugin.${entry.id}.repository`;
    if (!sample?.value || !sample.lastSuccessAt || sample.status === "error" || sample.value.repoId !== entry.mapping.repoId) {
      return [{ path, message: "仓库 Star 尚未成功核实，请更新仓库信息后再发布；查询失败不视为 0 Star" }];
    }
    return sample.value.stars < config.minRepositoryStars
      ? [{ path, message: `仓库 ${sample.value.stars} Star，低于统一收录门槛 ${config.minRepositoryStars} Star` }]
      : [];
  });
}

export function assertPublicationEligibility(entries: readonly Editorial[], snapshot: Observations) {
  const problems = publicationEligibilityProblems(entries, snapshot);
  if (problems.length) throw new Error(problems.map(problem => `${problem.path}: ${problem.message}`).join("\n"));
}
