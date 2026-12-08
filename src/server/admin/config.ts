import { isIPv4 } from "node:net";

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

export const adminCookiePrefix = "dsh-admin";
/** One-time password setup credentials are short lived and single use. */
export const adminSetupTokenMs = 15 * 60 * 1000;

type AdminAccess = { origin: string; client?: { header: string; value: string } };

function adminAccess(): AdminAccess | undefined {
  const raw = process.env.ADMIN_AUTH_URL?.trim();
  if (!raw) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { return undefined; }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return undefined;
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (loopbackHosts.has(url.hostname)) return { origin: url.origin };
  if (url.protocol !== "https:") return undefined;

  // The trusted ingress must replace the selected header on every request.
  switch (process.env.ADMIN_ACCESS_MODE) {
    case "ip": {
      const ip = process.env.DSH_ADMIN_CLIENT_IP;
      if (ip && isIPv4(ip)) return { origin: url.origin, client: { header: "x-real-ip", value: ip } };
      break;
    }
    case "mtls": {
      const pin = process.env.DSH_ADMIN_CLIENT_SHA256;
      if (pin && /^[a-f0-9]{64}$/.test(pin)) {
        return { origin: url.origin, client: { header: "x-dsh-client-sha256", value: pin } };
      }
      break;
    }
  }
}

export function adminOrigin() {
  return adminAccess()?.origin;
}

export function adminClientAllowed(origin: string, headers: Pick<Headers, "get">) {
  const access = adminAccess();
  if (!access || access.origin !== origin) return false;
  return !access.client || headers.get(access.client.header) === access.client.value;
}

export function adminSecret() {
  const secret = process.env.ADMIN_AUTH_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : undefined;
}

export function adminDatabaseUrl() {
  return process.env.DATABASE_URL?.trim() || undefined;
}

export function adminConfigured() {
  return Boolean(adminOrigin() && adminSecret() && adminDatabaseUrl());
}

export function adminSecureCookies() {
  return adminOrigin()?.startsWith("https://") ?? false;
}

export function adminSessionCookieName() {
  return `${adminSecureCookies() ? "__Secure-" : ""}${adminCookiePrefix}.session_token`;
}

/** Optional. Only set this when a trusted local ingress overwrites the header. */
export function adminTrustedSourceHeader() {
  const name = process.env.ADMIN_TRUSTED_SOURCE_HEADER?.trim().toLowerCase();
  return name && /^[a-z0-9-]{1,64}$/.test(name) ? name : undefined;
}

function positiveInteger(value: string | undefined, fallback: number, max: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= max ? parsed : fallback;
}

export function adminLoginLimits() {
  return {
    windowSeconds: positiveInteger(process.env.ADMIN_LOGIN_WINDOW_SECONDS, 15 * 60, 24 * 60 * 60),
    combination: positiveInteger(process.env.ADMIN_LOGIN_COMBINATION_LIMIT, 5, 1000),
    username: positiveInteger(process.env.ADMIN_LOGIN_USERNAME_LIMIT, 10, 1000),
    source: positiveInteger(process.env.ADMIN_LOGIN_SOURCE_LIMIT, 30, 1000),
  };
}

/**
 * Source address used for the independent budget. Without a configured
 * trusted ingress we deliberately ignore forwarding headers and treat the
 * loopback-only listener as a single trusted source.
 */
export function adminRequestSource(request: Request) {
  const header = adminTrustedSourceHeader();
  const value = header ? request.headers.get(header)?.split(",")[0]?.trim() : "";
  return value && value.length <= 64 && /^[0-9a-fA-F:.]+$/.test(value) ? value : "loopback";
}

export function normalizeAdminUsername(value: string) {
  return value.normalize("NFKC").trim().toLowerCase();
}

export function validAdminUsername(value: string) {
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(value);
}

export function validAdminPassword(value: string) {
  return value.length >= 12 && value.length <= 128;
}

/** Only same-admin-space paths are accepted as a post-login destination. */
export function safeAdminNext(value: string | null) {
  if (!value || value.length > 300) return "/admin";
  if (!value.startsWith("/admin") || value.startsWith("/admin/login") || value.startsWith("/admin//")) return "/admin";
  if (/[\u0000-\u001f\\]/.test(value)) return "/admin";
  return value;
}
