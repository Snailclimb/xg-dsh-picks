import { NextResponse } from "next/server";
import { pluginIntroImageBase } from "@/data/plugin-media";
import { readPublicCatalog } from "@/server/catalog/public-runtime";

export const dynamic = "force-dynamic";

const allowedImageTypes = /^image\/(png|jpeg|webp|gif|avif)(?:;|$)/i;
const maxImageBytes = 10 * 1024 * 1024;

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const plugin = (await readPublicCatalog()).publicPlugin(id);
  const source = plugin?.introImageUrl;
  if (!source || !source.startsWith(pluginIntroImageBase)) {
    return new NextResponse(null, { status: 404 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(source, { signal: AbortSignal.timeout(8_000) });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
  if (!upstream.ok) {
    return new NextResponse(null, { status: 404 });
  }

  const contentType = upstream.headers.get("content-type")?.trim() ?? "";
  if (!allowedImageTypes.test(contentType)) {
    return new NextResponse(null, { status: 415 });
  }
  const contentLength = Number(upstream.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxImageBytes) {
    return new NextResponse(null, { status: 413 });
  }

  const bytes = await upstream.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > maxImageBytes) {
    return new NextResponse(null, { status: 413 });
  }

  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
