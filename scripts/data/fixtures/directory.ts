import editorial from "../../../content/plugins/editorial.json";
import catalog from "../../../src/data/generated/catalog.json";
import rawGroups from "./legacy-groups.json";
import { groupPluginIds } from "../../../src/lib/directory";
import { catalogSchema, directoryGroups, editorialRecord } from "../schema";

export const groups = directoryGroups.parse(rawGroups);
const seed = editorialRecord.parse(editorial[0]);
const plugin = catalogSchema.parse(catalog).plugins[0];

// Keep pagination, search and suite tests independent of the sample catalog size.
const examples = Array.from({ length: 40 }, (_, index) => ({
  id: "example-" + index, repositoryUrl: "https://github.com/example/plugin-" + index, repoId: index + 1,
}));
for (const [index, group] of groups.entries()) {
  const repositoryUrl = group.sources[0].split("/blob/")[0];
  for (const id of groupPluginIds(group)) examples.push({ id, repositoryUrl, repoId: index + 101 });
}
export const entries = examples.map(({ id, repositoryUrl, repoId }) => ({
  ...seed, id, mapping: { ...seed.mapping, repositoryUrl, repoId },
}));
export const plugins = examples.map(({ id, repositoryUrl }) => ({
  ...plugin, id, repositoryUrl, category: "interface",
  name: id === "zhu1090093659-dsh-client-ui-session-id" ? "DSH 会话 ID 助手" : id,
}));
