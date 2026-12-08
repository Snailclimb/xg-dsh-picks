export const defaultCategories = [
  { id: "development", label: "编程开发", task: "代码编辑与诊断", redirectTo: null },
  { id: "research", label: "学习研究", task: "文献检索与引用", redirectTo: null },
  { id: "writing", label: "写作表达", task: "提示词模板与改写", redirectTo: null },
  { id: "office", label: "文档办公", task: "Office 编辑与解析", redirectTo: null },
  { id: "automation", label: "工作流自动化", task: "网页操作与定时任务", redirectTo: null },
  { id: "interface", label: "界面与会话", task: "文件引用与归档", redirectTo: null },
] as const;

export const categoryIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export type CategoryDefinition = {
  id: string;
  label: string;
  task: string;
  redirectTo: string | null;
};

export function isCategoryId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && value !== "uncategorized" && !Object.hasOwn(Object.prototype, value) && categoryIdPattern.test(value);
}

export function resolveCategory(registry: readonly CategoryDefinition[], id: unknown) {
  const seen = new Set<string>();
  let row = registry.find(category => category.id === id);
  while (row?.redirectTo) {
    if (seen.has(row.id)) return undefined;
    seen.add(row.id);
    const target = row.redirectTo;
    row = registry.find(category => category.id === target);
  }
  return row;
}
