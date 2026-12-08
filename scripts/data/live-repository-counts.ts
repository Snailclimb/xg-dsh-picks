import { z } from "zod";
import { shanghaiDay } from "../../src/lib/collection-date";
import type { Editorial } from "./schema";
import { repoSlug } from "./schema";
import { readJson, writeJson } from "./storage";
import type { Report } from "./report";

export const liveRepositoryCountsFile = "/var/lib/dsh-picks/repository-counts.json";
const count = z.number().int().nonnegative();
const counts = z.record(z.string(), z.object({ forks: count, openIssues: count, checkedAt: z.iso.datetime() }));
const repository = z.object({ databaseId: count, forkCount: count, issues: z.object({ totalCount: count }) });

export async function readLiveRepositoryCounts(file = liveRepositoryCountsFile) {
  return counts.parse(await readJson(file, {}));
}

// REST open_issues_count includes PRs. Query the separate issue count by repository,
// and bind each response to the reviewed numeric ID before exposing it on the site.
export async function refreshRepositoryCounts(file: string, plugins: Editorial[], report: Report, token?: string, transport = fetch) {
  const saved = await readLiveRepositoryCounts(file);
  const today = shanghaiDay(new Date().toISOString());
  const due = new Map<number, string>();
  for (const { mapping } of plugins) {
    const slug = repoSlug(mapping.repositoryUrl);
    if (!mapping.repoId || !slug) continue;
    const previous = saved[mapping.repoId];
    if (!previous || shanghaiDay(previous.checkedAt) !== today) due.set(mapping.repoId, slug);
  }
  const targets = [...due];
  let requests = 0;
  for (let offset = 0; offset < targets.length; offset += 30) {
    const batch = targets.slice(offset, offset + 30);
    const fields = batch.map(([, slug], i) => {
      const [owner, name] = slug.split("/");
      return `r${i}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){databaseId forkCount issues(states:OPEN){totalCount}}`;
    });
    let values: Record<string, unknown> = {};
    let error = token ? "GITHUB_COUNTS_UNAVAILABLE" : "GITHUB_COUNTS_TOKEN_MISSING";
    if (token) {
      try {
        requests++;
        const res = await transport("https://api.github.com/graphql", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ query: "query{" + fields.join(" ") + "}" }),
        });
        if (res.ok) values = (await res.json()).data ?? {};
        else error = "HTTP_" + res.status;
      } catch { /* Record the failure for each requested repository, retaining prior values. */ }
    }
    for (const [i, [id, slug]] of batch.entries()) {
      const result = repository.safeParse(values["r" + i]);
      if (!result.success || result.data.databaseId !== id) {
        report.rows.push({ operation: "fork-issue-counts", source: "github", target: slug, status: "failed",
          errorCode: error, retained: Boolean(saved[id]) });
        continue;
      }
      saved[id] = { forks: result.data.forkCount, openIssues: result.data.issues.totalCount, checkedAt: new Date().toISOString() };
      report.rows.push({ operation: "fork-issue-counts", source: "github", target: slug, status: "ok" });
    }
  }
  if (due.size) await writeJson(file, saved);
  return requests;
}
