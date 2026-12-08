import { headers } from "next/headers";
import { adminClientAllowed, adminOrigin } from "./config";
import { readAdminSession } from "./auth";

export async function adminPageRequest(path = "/admin") {
  const origin = adminOrigin();
  if (!origin) return null;
  const current = await headers();
  if (!adminClientAllowed(origin, current)) return null;
  const host = current.get("host")?.trim().toLowerCase();
  if (host && host !== new URL(origin).host.toLowerCase()) return null;
  return new Request(new URL(path, origin), { headers: current });
}

export async function adminPageIdentity(path = "/admin") {
  const request = await adminPageRequest(path);
  return request ? readAdminSession(request) : null;
}

export async function adminCurrentPath() {
  const value = (await headers()).get("x-admin-path");
  return value && value.startsWith("/admin") ? value : "/admin";
}
