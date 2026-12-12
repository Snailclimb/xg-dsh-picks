import { defaultCategories, type CategoryDefinition } from "./category-ids";
import releaseCategories from "./generated/categories.json";

export type { Catalog, Category, Featured, Plugin } from "./catalog-types";

export const brand = {
  name: "DeepSeek Harness 插件推荐",
  description: "发现实用插件，收藏更新与使用经验",
  repositoryUrl: "https://github.com/Snailclimb/xg-dsh-picks",
};

export const categoryRegistry: readonly CategoryDefinition[] = releaseCategories ?? defaultCategories;
export const categories = categoryRegistry.filter(category => !category.redirectTo);

export const guides = [
  {
    id: "choose",
    title: "按任务找插件",
    body: "用「论文检索」「提示词」等任务词搜索，或按分类浏览。已知道插件 ID 或 GitHub 仓库地址时，也可以直接粘贴到搜索框。",
  },
  {
    id: "environment",
    title: "核对安装条件",
    body: "打开详情确认 Harness 版本、Web 或 Desktop 入口，以及 API Key、本地服务等依赖。按作者文档安装。",
  },
  {
    id: "sample",
    title: "安装后先试一个样例",
    body: "在自己的环境中用样例文件走一遍。遇到资料与实际不符，可从详情页提交纠错。",
  },
] as const;
