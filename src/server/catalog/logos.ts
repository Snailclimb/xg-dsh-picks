import { createHash } from "node:crypto";
import { z } from "zod";
import { recordAudit } from "../admin/audit";
import type { AdminIdentity } from "../admin/auth";
import { AdminError } from "../admin/http";
import { requireBaseline } from "./http";
import { catalogDatabase } from "./db";
import { catalogLogoAsset } from "./schema";

const maxInputBytes = 512 * 1024;
const maxOutputBytes = 24 * 1024;
const maxDimension = 1024;

const metaInput = z.strictObject({
  sourceUrl: z.string().trim().min(1).max(1000).refine((value) => value.startsWith("https://"), "来源必须使用 https"),
  sourceLabel: z.string().trim().min(1).max(300),
  basis: z.string().trim().min(1).max(1000),
  checkedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

async function loadSharp() {
  try {
    const loaded = await import("sharp");
    return loaded.default;
  } catch {
    throw new AdminError(503, "IMAGE_SUPPORT_UNAVAILABLE");
  }
}

/**
 * Decodes the uploaded bytes with sharp, verifies the real image type and
 * dimensions, then re-encodes to a small WebP. SVG, remote fetches and
 * caller-supplied paths are never accepted.
 */
export async function uploadLogo(input: {
  bytes: Uint8Array;
  contentType: string;
  meta: unknown;
  actor: Pick<AdminIdentity, "id" | "username" | "role">;
}) {
  await requireBaseline();
  const contentType = input.contentType.split(";")[0].trim().toLowerCase();
  if (contentType !== "image/png" && contentType !== "image/webp") throw new AdminError(415, "UNSUPPORTED_IMAGE");
  if (input.bytes.byteLength === 0) throw new AdminError(422, "INVALID_IMAGE");
  if (input.bytes.byteLength > maxInputBytes) throw new AdminError(413, "IMAGE_TOO_LARGE");
  const meta = metaInput.parse(input.meta);
  const sharp = await loadSharp();

  let decoded;
  try {
    decoded = sharp(Buffer.from(input.bytes), { failOn: "error", limitInputPixels: maxDimension * maxDimension });
    const info = await decoded.metadata();
    if (info.format !== "png" && info.format !== "webp") throw new AdminError(415, "UNSUPPORTED_IMAGE");
    if (!info.width || !info.height || info.width > maxDimension || info.height > maxDimension) {
      throw new AdminError(422, "INVALID_IMAGE_DIMENSIONS");
    }
  } catch (error) {
    if (error instanceof AdminError) throw error;
    throw new AdminError(422, "INVALID_IMAGE");
  }

  let output: Buffer | null = null;
  for (const quality of [82, 72, 62, 52]) {
    output = await sharp(Buffer.from(input.bytes), { failOn: "error", limitInputPixels: maxDimension * maxDimension })
      .rotate()
      .resize(128, 128, { fit: "inside", withoutEnlargement: true })
      .webp({ quality, effort: 4 })
      .toBuffer();
    if (output.byteLength <= maxOutputBytes) break;
  }
  if (!output || output.byteLength > maxOutputBytes) throw new AdminError(422, "IMAGE_TOO_LARGE");

  const sha256 = createHash("sha256").update(output).digest("hex");
  const width = Math.min(128, (await sharp(output).metadata()).width ?? 128);
  const metadata = await sharp(output).metadata();
  const asset = {
    sha256,
    contentType: "image/webp",
    bytesBase64: output.toString("base64"),
    width: width,
    height: metadata.height ?? width,
    sourceUrl: meta.sourceUrl,
    sourceLabel: meta.sourceLabel,
    basis: meta.basis,
    checkedAt: meta.checkedAt,
    createdBy: input.actor.id,
  };
  await catalogDatabase().transaction(async (tx) => {
    await tx.insert(catalogLogoAsset).values(asset).onConflictDoNothing({ target: catalogLogoAsset.sha256 });
    await recordAudit({
      actor: { type: input.actor.role, id: input.actor.id, name: input.actor.username },
      action: "logo.upload",
      targetType: "logo",
      targetId: sha256,
      result: "success",
      detail: { bytes: output!.byteLength, contentType: "image/webp", sourceLabel: meta.sourceLabel },
    }, tx);
  });
  return {
    sha256,
    contentType: "image/webp",
    width: asset.width,
    height: asset.height,
    bytes: output.byteLength,
    preview: "/admin/api/logos/" + sha256,
  };
}
