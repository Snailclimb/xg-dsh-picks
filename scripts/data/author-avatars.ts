import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import catalog from "../../src/data/generated/catalog.json";
import { githubRepositoryOwner } from "../../src/data/plugin-icons";
import { projectRoot } from "./storage";

const run = promisify(execFile);
const manifestPath = join(projectRoot, "src/data/generated/author-avatars.json");
const assetDir = join(projectRoot, "public/author-avatars");
type Avatar = { path: string; sourceUrl: string; checkedAt: string };

async function main() {
  const previous = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, Avatar>;
  const owners = [...new Set(catalog.plugins.flatMap(({ repositoryUrl }) => {
    const owner = githubRepositoryOwner(repositoryUrl);
    return owner ? [owner.toLowerCase()] : [];
  }))];
  await mkdir(assetDir, { recursive: true });
  const avatars: Record<string, Avatar> = {};
  let next = 0;
  let failed = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < owners.length) {
      const owner = owners[next++];
      const sourceUrl = `https://github.com/${owner}.png?size=128`;
      try {
        const { stdout } = await run("curl", ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https", "--max-time", "20", "--max-filesize", "2097152", sourceUrl], { encoding: "buffer", maxBuffer: 2 * 1024 * 1024 });
        const image = await sharp(stdout, { limitInputPixels: 16_000_000 }).rotate().resize(128, 128, { fit: "cover" }).webp({ quality: 82 }).toBuffer();
        const hash = createHash("sha256").update(image).digest("hex").slice(0, 12);
        const file = `${owner}-${hash}.webp`;
        await writeFile(join(assetDir, file), image);
        avatars[owner] = { path: `/author-avatars/${file}`, sourceUrl, checkedAt: new Date().toISOString() };
      } catch {
        failed++;
        if (previous[owner]) {
          try { await readFile(join(projectRoot, "public", previous[owner].path.replace(/^\//, ""))); avatars[owner] = previous[owner]; } catch { /* keep the fallback icon */ }
        }
        console.error(`头像获取失败：${owner}`);
      }
    }
  }));
  const sorted = Object.fromEntries(Object.entries(avatars).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(manifestPath + ".tmp", JSON.stringify(sorted, null, 2) + "\n");
  await rename(manifestPath + ".tmp", manifestPath);
  console.log(`已保存 ${Object.keys(sorted).length} / ${owners.length} 个作者头像；${failed} 个获取失败`);
  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "头像采集失败"); process.exitCode = 1; });
