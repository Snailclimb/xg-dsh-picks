import { createHash } from "node:crypto";
import { readHomeDirectory } from "@/server/catalog/home-directory";
import { route } from "@/server/community/http";

type Directory = Awaited<ReturnType<typeof readHomeDirectory>>;
const representations = new WeakMap<Directory, { json: string; etag: string }>();

export const GET = route(async (request: Request) => {
  const directory = await readHomeDirectory(process.env.PUBLIC_REPOSITORY_METRICS_ENABLED === "1");
  let representation = representations.get(directory);
  if (!representation) {
    const json = JSON.stringify(directory);
    const etag = '"' + createHash("sha256").update(json).digest("base64url") + '"';
    representation = { json, etag };
    representations.set(directory, representation);
  }
  const { json, etag } = representation;
  const headers = { "Cache-Control": "private, no-store", ETag: etag, "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(json, { headers });
});
