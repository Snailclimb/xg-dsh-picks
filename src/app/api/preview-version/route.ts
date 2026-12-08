import categoryData from "@/data/generated/categories.json";
import catalog from "@/data/generated/catalog.json";
import groups from "../../../../content/plugins/groups.json";
import { githubOwnerAvatar, pluginIconFor } from "@/data/plugin-icons";
import release from "@/data/generated/release.json";
import { dataVersion, filePreviewVersion } from "@/server/preview-version";

export function GET() {
  const icons = catalog.plugins.map(plugin => pluginIconFor(plugin));
  const version = dataVersion(catalog.plugins, groups, icons, categoryData);
  return Response.json({ version: release.releaseId ? version : filePreviewVersion(version, catalog.plugins.map(plugin => githubOwnerAvatar(plugin.repositoryUrl) ?? null)) }, {
    headers: { "Cache-Control": "no-store" },
  });
}
