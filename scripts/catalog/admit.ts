import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { checkAdmissionBaseline, precheckAdmission, rejectAdmission } from "../../src/server/catalog/admission";
import { baselineEditorial } from "../../src/server/catalog/store";
import { registryFromPackage } from "../../src/server/catalog/category-validation";
import { catalogDbEnabled, runtimeCatalogEnabled } from "../../src/server/catalog/config";
import { closeCatalogDatabase } from "../../src/server/catalog/db";
import { requireBaseline } from "../../src/server/catalog/http";
import { authorizeCli, publishAdmission } from "../../src/server/catalog/releases";
import { uploadLogo } from "../../src/server/catalog/logos";
import { AdminError } from "../../src/server/admin/http";
import { projectRoot, saveReport } from "../data/storage";
import { admissionHttp, prepareAdmission, resolveListed, type ListedSource } from "./admission-source";
import { MissingInstallGuide, reviewInstall } from "./admission-install-review";
import { prepareCopy, publishImage } from "./admission-author";

function reason(error: unknown) {
  if (error instanceof AdminError && Array.isArray(error.detail))
    return error.detail.map(({ path, message }) => path + "：" + message).join("，");
  if (error instanceof z.ZodError) return error.issues.map(x => x.path.join(".") + "：" + x.message).join("，");
  return error instanceof Error ? error.message : "正式收录失败";
}

export async function admitList(inputs: (string | ListedSource)[], username: string, services: { http: typeof admissionHttp; writeCopy: typeof prepareCopy; upload: typeof publishImage; reviewInstall?: typeof reviewInstall } = {
  http: admissionHttp, writeCopy: prepareCopy, upload: publishImage,
}) {
  if (!catalogDbEnabled() || !runtimeCatalogEnabled()) throw new Error("正式收录要求编辑与公开目录均使用数据库");
  const operator = await authorizeCli(username);
  const rows: { input: string; status: "published" | "rejected" | "skipped"; candidateId?: string; reason?: string; path?: string; releaseId?: string; iconSource?: { kind: string; url: string } }[] = [];
  const reportId = "run-" + new Date().toISOString().replace(/[:.]/g, "-").toLowerCase() + "-" + randomUUID().slice(0, 8);
  const dir = join(process.env.DSH_DATA_REPORT_DIR || join(projectRoot, "reports/data/catalog"), "admissions");
  if (inputs.length) await saveReport(dir, reportId, { inputs, rows });
  for (const input of inputs) {
    const label = typeof input === "string" ? input : [input.repositoryUrl, input.subpath].filter(Boolean).join("/");
    try {
      const http = services.http();
      const { pkg } = await requireBaseline();
      if (typeof input === "string" && !input.includes("/")) {
        const name = input.toLowerCase();
        const known = baselineEditorial(pkg).filter(entry => [entry.id, entry.name, ...entry.aliases].some(n => n.toLowerCase() === name));
        if (known.length > 1) throw new Error("名称匹配多个条目，请提供作者仓库：" + known.map(e => e.id).join("、"));
        if (known.length === 1) checkAdmissionBaseline(pkg, { ...known[0], names: [input] });
      }
      const source = typeof input === "string" ? await resolveListed(input, http) : input;
      const categories = registryFromPackage(pkg).filter(row => !row.redirectTo).map(row => row.id);
      const { item, icon, cover } = await prepareAdmission(source, categories, http, services.writeCopy,
        async identity => {
          checkAdmissionBaseline(pkg, identity, true);
          await precheckAdmission(identity, true);
        }, services.reviewInstall);
      checkAdmissionBaseline(pkg, { ...item, names: [item.fields.name, ...item.fields.aliases] });
      await precheckAdmission(item);
      if (icon) {
        const asset = await uploadLogo({ bytes: icon.bytes, contentType: "image/png", meta: icon.meta,
          actor: { id: operator.id, username, role: "admin" } });
        item.icon = { kind: "logo", sha256: asset.sha256, path: "/plugin-icons/" + item.id + "." + asset.sha256.slice(0, 8) + ".webp", ...icon.meta };
      }
      const uploaded = await services.upload(item.id, cover);
      if (uploaded.url !== item.fields.introImageUrl) throw new Error("代表图上传地址与发布地址不一致");
      item.reason += "\n" + uploaded.provenance;
      const release = await publishAdmission(item, username);
      rows.push({ input: label, status: "published", path: "/plugins/" + item.id, releaseId: release.releaseId,
        ...("iconSource" in release ? { iconSource: release.iconSource } : {}) });
    } catch (error) {
      if (error instanceof MissingInstallGuide) {
        try {
          const admin = await authorizeCli(username);
          const candidateId = await rejectAdmission(error.source, error.message, { id: admin.id, username });
          rows.push({ input: label, status: "rejected", reason: error.message, candidateId });
        } catch (writeError) { rows.push({ input: label, status: "skipped", reason: reason(writeError) }); }
      } else rows.push({ input: label, status: "skipped", reason: reason(error) });
    }
    await saveReport(dir, reportId, { inputs, rows });
  }
  return { rows, report: inputs.length ? join(dir, reportId + ".json") : null };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { as: { type: "string" }, file: { type: "string" } } });
  const username = values.as || process.env.CATALOG_ADMISSION_ADMIN;
  if (!username) throw new Error("请用 --as 或 CATALOG_ADMISSION_ADMIN 指定现有管理员");
  const inputs = [...positionals];
  if (values.file) inputs.push(...(await readFile(values.file, "utf8")).split(/\r?\n/).map(s => s.trim()).filter(Boolean));
  if (!inputs.length) throw new Error("请提供插件名称、仓库链接、npm:包名或 --file 每行一项的名单");
  const result = await admitList(inputs, username);
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(reason(e)); process.exitCode = 1; }).finally(closeCatalogDatabase);
}
