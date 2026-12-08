import { connection } from "next/server";
import { PublicPluginPage, pluginMetadata } from "@/server/catalog/detail-page";
import { directoryQueryFromParams } from "@/lib/plugin-links";

export const generateMetadata = pluginMetadata;

export default async function CatalogPluginRender({ params, searchParams }: PageProps<"/catalog-render/plugins/[id]">) {
  await connection();
  return <PublicPluginPage id={(await params).id} directorySearch={directoryQueryFromParams(await searchParams)}
    live={process.env.PUBLIC_REPOSITORY_METRICS_ENABLED === "1"} />;
}
