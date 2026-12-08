const key = "dsh-picks:favorites:v1";

export function favoritesSnapshot() {
  try {
    return localStorage.getItem(key) ?? "[]";
  } catch {
    return "[]";
  }
}

export function validFavorites(raw: string, knownIds?: ReadonlySet<string>) {
  try {
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids)) {
      return new Set(ids.filter((id): id is string => typeof id === "string" && (!knownIds || knownIds.has(id))));
    }
  } catch {
    // Old or corrupted storage should never prevent browsing.
  }
  return new Set<string>();
}
