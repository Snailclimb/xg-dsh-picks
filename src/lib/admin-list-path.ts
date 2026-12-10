export function listPath(base: string, values: {
  q?: string; status?: string; cursor?: string | null; tab?: string; method?: string; category?: string; page?: number; sort?: string;
}) {
  const params = new URLSearchParams();
  if (values.q) params.set("q", values.q);
  if (values.status) params.set("status", values.status);
  if (values.sort) params.set("sort", values.sort);
  if (values.category) params.set("category", values.category);
  if (values.page && values.page > 1) params.set("page", String(values.page));
  if (values.method) params.set("method", values.method);
  if (values.tab) params.set("tab", values.tab);
  if (values.cursor) params.set("cursor", values.cursor);
  const search = params.toString();
  return base + (search ? "?" + search : "");
}

export function detailHref(base: string, id: string, returnPath: string) {
  return base + "/" + encodeURIComponent(id) + "?return=" + encodeURIComponent(returnPath);
}
