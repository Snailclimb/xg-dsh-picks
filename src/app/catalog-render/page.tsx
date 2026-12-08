import { publicMetadata } from "@/lib/public-site";
import { connection } from "next/server";
import { directoryQueryFromParams } from "@/lib/plugin-links";
import { CatalogHome } from "@/server/catalog/home-page";

export const metadata = publicMetadata("/");

export default async function CatalogRender({ searchParams }: PageProps<"/catalog-render">) {
  await connection();
  return <CatalogHome initialSearch={directoryQueryFromParams(await searchParams)} live={process.env.PUBLIC_REPOSITORY_METRICS_ENABLED === "1"} />;
}
