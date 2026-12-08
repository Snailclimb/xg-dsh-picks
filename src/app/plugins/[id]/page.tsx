import { publicCommunityPluginIds } from "@/data/public-catalog";
import { PublicPluginPage, pluginMetadata } from "@/server/catalog/detail-page";
import { runtimeCatalogEnabled } from "@/server/catalog/config";

export const revalidate = 300;
export const generateMetadata = pluginMetadata;

export function generateStaticParams() {
  return runtimeCatalogEnabled() ? [] : publicCommunityPluginIds.map(id => ({ id }));
}

export default async function PluginPage({ params }: PageProps<"/plugins/[id]">) {
  return <PublicPluginPage id={(await params).id} />;
}
