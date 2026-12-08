import { directoryPlugin } from "@/lib/directory-card";
import { readPublicCatalog } from "@/server/catalog/public-runtime";

export const dynamic = "force-dynamic";

export async function GET() {
  const catalog = await readPublicCatalog();
  const plugins = catalog.publicPlugins.map(plugin => directoryPlugin(
    plugin,
    catalog.registry.find(category => category.id === plugin.category)?.label,
  ));
  return Response.json(
    { plugins, presentation: catalog.presentation },
    { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  );
}
