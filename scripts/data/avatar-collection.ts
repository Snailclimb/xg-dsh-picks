import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { githubRepositoryOwner } from "../../src/data/plugin-icons";
import type { Observations } from "./schema";
import { writeJson } from "./storage";

const run = promisify(execFile);
const interval = 30 * 24 * 60 * 60 * 1000;
type Avatars = NonNullable<Observations["authorAvatars"]>;
type Download = (url: string) => Promise<Buffer>;

async function download(url: string) {
  const { stdout } = await run("curl", ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "8", "--max-time", "25", "--retry", "1", "--retry-max-time", "45", "--max-filesize", "2097152", url], { encoding: "buffer", maxBuffer: 2 * 1024 * 1024 });
  return stdout;
}

async function downloadOwner(owner: string, source: string) {
  try { return await download(source); } catch {
    // The numeric CDN path also works when the username endpoint times out.
    const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
    const response = await fetch(new URL("/users/" + owner, "https://api.github.com"), {
      redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    });
    if (!response.ok) throw new Error("AVATAR_OWNER_HTTP_" + response.status);
    const account = await response.json();
    if (typeof account.login !== "string" || account.login.toLowerCase() !== owner ||
        !Number.isSafeInteger(account.id) || account.id < 1) throw new Error("AVATAR_OWNER_MISMATCH");
    return download("https://avatars.githubusercontent.com/u/" + account.id + "?s=128");
  }
}

/** Collect only missing or month-old owners. Failures preserve the last good image. */
export async function collectAuthorAvatars(snapshot: Observations, repositoryUrls: readonly string[], options: { now?: number; download?: Download; force?: boolean } = {}) {
  const now = options.now ?? Date.now();
  const avatars: Avatars = snapshot.authorAvatars ??= {};
  const owners = [...new Set(repositoryUrls.flatMap((url) => {
    const owner = githubRepositoryOwner(url);
    return owner ? [owner.toLowerCase()] : [];
  }))];
  let next = 0;
  let succeeded = 0;
  const failedOwners: string[] = [];
  let skipped = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < owners.length) {
      const owner = owners[next++];
      const old = avatars[owner];
      if (!options.force && old && now - Date.parse(old.checkedAt) < interval) { skipped++; continue; }
      try {
        const sourceUrl = `https://github.com/${owner}.png?size=128`;
        // Keep the canonical profile URL in existing snapshots. Fetch the same image directly from GitHub’s avatar CDN.
        const source = `https://avatars.githubusercontent.com/${owner}?s=128`;
        const raw = options.download ? await options.download(source) : await downloadOwner(owner, source);
        const bytes = await sharp(raw, { limitInputPixels: 16_000_000 }).rotate().resize(128, 128, { fit: "cover" }).webp({ quality: 82 }).toBuffer();
        if (bytes.length > 75_000) throw new Error("AVATAR_TOO_LARGE");
        const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
        avatars[owner] = { path: `/author-avatars/${owner}-${hash}.webp`, sourceUrl, checkedAt: new Date(now).toISOString(), bytesBase64: bytes.toString("base64") };
        succeeded++;
      } catch { failedOwners.push(owner); }
    }
  }));
  return { total: owners.length, succeeded, failed: failedOwners.length, failedOwners: failedOwners.sort(), skipped };
}

/** Candidate images stay separate from the assets used by published releases. */
export async function collectCandidateAvatars(snapshot: Observations, repositoryUrls: readonly string[], options: { now?: number; download?: Download; force?: boolean } = {}) {
  const candidateSnapshot: Observations = { schemaVersion: 1, repositories: {}, plugins: {}, authorAvatars: snapshot.candidateAvatars ?? {} };
  const result = await collectAuthorAvatars(candidateSnapshot, repositoryUrls, options);
  snapshot.candidateAvatars = candidateSnapshot.authorAvatars;
  return result;
}

/** Materialize only verified snapshot bytes; preserve source-tree avatars from older releases. */
export async function materializeAuthorAvatars(snapshot: Observations, root: string) {
  const manifestPath = join(root, "src/data/generated/author-avatars.json");
  let manifest: Record<string, { path: string; sourceUrl: string; checkedAt: string }> = {};
  try { manifest = JSON.parse(await readFile(manifestPath, "utf8")); } catch { /* no previous manifest */ }
  await mkdir(join(root, "public/author-avatars"), { recursive: true });
  for (const [owner, avatar] of Object.entries(snapshot.authorAvatars ?? {})) {
    const bytes = Buffer.from(avatar.bytesBase64, "base64");
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
    if (avatar.path !== `/author-avatars/${owner}-${hash}.webp` || bytes.length > 75_000) throw new Error("AVATAR_HASH_MISMATCH");
    await writeFile(join(root, "public", avatar.path.slice(1)), bytes);
    manifest[owner] = { path: avatar.path, sourceUrl: avatar.sourceUrl, checkedAt: avatar.checkedAt };
  }
  await writeJson(manifestPath, Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b))));
}
