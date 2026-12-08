import { brand } from "@/data/plugins";
import { publicMetadata } from "@/lib/public-site";
import { CatalogHome } from "@/server/catalog/home-page";

export const metadata = { ...publicMetadata("/"), title: brand.name };

export default function Page() {
  return <CatalogHome />;
}
