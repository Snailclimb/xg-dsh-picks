import { z } from "zod";
import { defaultCategories, isCategoryId, resolveCategory, type CategoryDefinition } from "../../data/category-ids";

const id = z.string().refine(isCategoryId, "分类 ID 应为小写字母、数字或连字符");
export const categoryDefinitions = z.array(z.strictObject({
  id,
  label: z.string().trim().min(1, "请输入分类名称").max(30),
  task: z.string().trim().max(60),
  redirectTo: id.nullable(),
})).min(1).max(100);

export function categoryProblems(categories: readonly CategoryDefinition[], baseline: readonly CategoryDefinition[] = []) {
  const problems: { path: string; message: string }[] = [];
  const ids = new Set<string>();
  const labels = new Set<string>();
  for (const category of categories) {
    const path = "categories." + category.id;
    if (ids.has(category.id)) problems.push({ path, message: "分类 ID 重复" });
    ids.add(category.id);
    if (category.redirectTo) {
      if (!resolveCategory(categories, category.id)) problems.push({ path, message: "停用分类需要指向可用分类，迁移路径不能循环" });
    } else {
      const key = category.label.normalize("NFKC").toLowerCase();
      if (labels.has(key)) problems.push({ path, message: "启用中的分类名称重复" });
      labels.add(key);
    }
  }
  if (!labels.size) problems.push({ path: "categories", message: "至少保留一个启用分类" });
  for (const previous of baseline) {
    const current = categories.find(category => category.id === previous.id);
    if (!current || (previous.redirectTo && current.redirectTo !== previous.redirectTo)) {
      problems.push({ path: "categories." + previous.id, message: "请保留已发布分类及其旧链接的迁移路径" });
    }
  }
  return problems;
}

export function registryFromPackage(pkg?: { categories?: CategoryDefinition[] } | null) {
  return pkg?.categories ?? defaultCategories;
}

export function assertCatalogCategories(entries: readonly { id: string; category: string }[], registry: readonly CategoryDefinition[]) {
  const active = new Set(registry.filter(category => !category.redirectTo).map(category => category.id));
  const invalid = entries.find(entry => !active.has(entry.category));
  if (invalid) throw new Error(`插件 ${invalid.id} 的分类 ${invalid.category} 未启用`);
}
