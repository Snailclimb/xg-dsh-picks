import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    // next start runs from the immutable release directory, even after the
    // current symlink is pointed at another release.
    const buildId = (await readFile(join(process.cwd(), ".next", "BUILD_ID"), "utf8")).trim();
    if (!buildId) throw new Error("APP_VERSION_UNAVAILABLE");
    return Response.json({ buildId }, { headers });
  } catch {
    return Response.json({ error: "APP_VERSION_UNAVAILABLE" }, { status: 503, headers });
  }
}
