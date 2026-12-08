export function communityOrigin() {
  const raw = process.env.BETTER_AUTH_URL?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return undefined;
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function githubCredentials() {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return undefined;
  return { clientId, clientSecret };
}

export function authConfigured() {
  return Boolean(communityOrigin() && process.env.DATABASE_URL && (process.env.BETTER_AUTH_SECRET?.trim().length ?? 0) >= 32);
}
