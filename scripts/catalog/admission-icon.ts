import { posix } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { relativePath } from "../data/schema";

/** Prefer the installation manifest over explicit product branding in the author's README. */
export async function packageIcon(manifest: unknown, unit: string, read: (path: string) => Promise<unknown>,
  blob: (path: string) => string, name: string, date: string, readme?: { path: string; basis: string }) {
  const parsed = z.object({ icon: z.unknown().optional() }).safeParse(manifest);
  const value = parsed.success ? parsed.data.icon : undefined;
  const declared = value != null && value !== "";
  if (!declared && !readme) return;
  if (declared && typeof value !== "string") throw new Error("作者清单的项目图标待核实");
  const file = declared ? (value as string).replace(/^\.\//, "") : readme!.path;
  if (!relativePath.safeParse(file).success || !/\.(svg|png|webp|jpe?g)$/i.test(file) || file.includes(":"))
    throw new Error("作者清单的项目图标路径或格式待核实");
  const path = declared ? posix.join(unit, file) : file;
  const raw = z.object({ type: z.literal("file"), path: z.literal(path), encoding: z.literal("base64"),
    content: z.string().min(1).max(750_000) }).safeParse(await read(path));
  if (!raw.success) throw new Error("未能读取作者项目图标：" + path);
  const source = Buffer.from(raw.data.content, "base64");
  if (!source.length || source.length > 512 * 1024) throw new Error("项目图标大小待核实");
  const img = sharp(source, { limitInputPixels: 4_194_304, failOn: "error" });
  const info = await img.metadata();
  if (!["svg", "png", "jpeg", "webp"].includes(info.format ?? "")) throw new Error("项目图标格式待核实");
  const bytes = await img.rotate().resize(128, 128, { fit: "inside" }).png().toBuffer();
  return { bytes, meta: { sourceUrl: blob(path), sourceLabel: name + " 项目图标",
    basis: declared ? "作者在该安装单元的 package.json 中指定此图标。" : readme!.basis, checkedAt: date } };
}
