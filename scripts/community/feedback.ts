import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { closeDatabase } from "../../src/server/community/db";
import { getFeedback, handleFeedback, listFeedback } from "../../src/server/community/feedback";
import { CommunityError } from "../../src/server/community/store";
import { uuid } from "../../src/server/community/validation";
import { submission } from "../data/schema";

const status = z.enum(["pending", "resolved", "rejected"]);
const operator = z.string().trim().min(1).max(100);
const note = z.string().trim().min(1).max(1000);

async function main() {
  const [action, id, value, detail, ...extra] = process.argv.slice(2);
  if (action === "list" && !value) {
    console.log(JSON.stringify(await listFeedback(status.parse(id ?? "pending")), null, 2));
    return;
  }
  if (action === "show" && !value) {
    console.log(JSON.stringify(await getFeedback(uuid.parse(id)), null, 2));
    return;
  }
  if (action === "export" && value && !detail) {
    const { input, status } = await getFeedback(uuid.parse(id));
    if (input.kind !== "submission" || status === "rejected") throw new CommunityError(400, "NOT_EXPORTABLE");
    const { repositoryUrl, subpath, npmPackage, summary, evidence } = input;
    const data = submission.parse({ repositoryUrl, subpath, npmPackage, summary, evidence });
    await writeFile(value, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log("已导出候选 JSON，可由维护者通过 data:import 进入待审队列。");
    return;
  }
  if ((action === "resolve" || action === "reject") && !extra.length) {
    await handleFeedback(uuid.parse(id), action === "resolve" ? "resolved" : "rejected", operator.parse(value), note.parse(detail));
    console.log("已记录处理结果。");
    return;
  }
  console.error("用法：npm run community:feedback -- list [pending|resolved|rejected] | show <ID> | export <ID> <文件> | resolve/reject <ID> <处理人> <理由>");
  process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof CommunityError ? "反馈处理失败 " + error.code : "请检查参数、目标文件和数据库连接。");
  process.exitCode = 1;
}).finally(closeDatabase);
