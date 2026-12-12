import { readDirectoryPage, writeDirectoryPage } from "./directory";
import { readFilters, writeFilters } from "./filters";
import { isCategoryId } from "@/data/category-ids";

export function directoryFilterQuery(search: string) {
  const filters = readFilters(search);
  const category = new URLSearchParams(search).get("category");
  // The live registry resolves category IDs when it renders the directory.
  if (isCategoryId(category)) filters.category = category;
  return writeFilters("", filters);
}

export function directoryQuery(search: string) {
  return writeDirectoryPage(directoryFilterQuery(search), readDirectoryPage(search));
}

export function directoryQueryFromParams(params: Record<string, string | string[] | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) search.set(key, first);
  }
  return directoryQuery(search.toString());
}

export function pluginHref(id: string, search = "") {
  return "/plugins/" + encodeURIComponent(id) + directoryQuery(search);
}

export function returnDirectoryHref(search: string) {
  return "/" + directoryQuery(search) + "#plugins";
}
