import { connection } from "next/server";
import { Home } from "@/components/home";
import { freshnessSnapshot } from "@/lib/metrics";
import { runtimeCatalogEnabled } from "./config";
import { homePreview, readHomeDirectory } from "./home-directory";

export async function CatalogHome({ initialSearch = "", live = false }: { initialSearch?: string; live?: boolean }) {
  if (runtimeCatalogEnabled()) await connection();
  const catalog = await readHomeDirectory(live);
  const renderedAt = freshnessSnapshot();
  return <Home preview={homePreview(catalog, initialSearch, renderedAt)} renderedAt={renderedAt} initialSearch={initialSearch} />;
}
