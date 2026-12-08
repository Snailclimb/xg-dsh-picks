import { closeDatabase } from "../../src/server/community/db";
import { CommunityError, listReports, moderateComment } from "../../src/server/community/store";
import { uuid } from "../../src/server/community/validation";

async function main() {
  const [action, id, operator, ...extra] = process.argv.slice(2);
  if (action === "list" && !id) {
    console.log(JSON.stringify(await listReports(), null, 2));
    return;
  }
  if ((action === "hide" || action === "restore") && uuid.safeParse(id).success && operator?.trim() &&
      operator.trim().length <= 100 && !extra.length) {
    await moderateComment(id, action, operator.trim());
    console.log(action === "hide" ? "已隐藏评论" : "已恢复评论");
    return;
  }
  console.error("用法：npm run community:moderate -- list | hide <评论 ID> <操作者> | restore <评论 ID> <操作者>");
  process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof CommunityError && error.status === 404 ? "找不到可处理的评论" : "社区管理操作失败");
  process.exitCode = 1;
}).finally(closeDatabase);
