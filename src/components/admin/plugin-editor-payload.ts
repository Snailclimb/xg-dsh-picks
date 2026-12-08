import { lines } from "./api";

type Fields = Record<string, unknown>;
type Mapping = Record<string, unknown> | null;
type Icon = { kind: "icon"; key: string } | { kind: "logo"; sha256: string; [key: string]: unknown } | null;
export type EditorSnapshot = { fields: Fields; mapping: Mapping; icon: Icon };

export function editorSnapshot(fields: Fields, mapping: Mapping, icon: Icon): EditorSnapshot {
  const tags = Array.isArray(fields.tags) ? fields.tags : [];
  return {
    fields: { ...fields, aliases: Array.isArray(fields.aliases) ? fields.aliases.join("\n") : "", tag0: tags[0] ?? "", tag1: tags[1] ?? "" },
    mapping: mapping ? { ...mapping, files: Array.isArray(mapping.files) ? mapping.files.join("\n") : "" } : null,
    icon,
  };
}

function different(a: unknown, b: unknown) { return JSON.stringify(a) !== JSON.stringify(b); }
function string(value: unknown) { return typeof value === "string" ? value.trim() : ""; }

export function editorPayload(current: EditorSnapshot, saved: EditorSnapshot) {
  const fields: Fields = {};
  const optional = new Set(["featured", "sourceDocUrl", "introImageUrl", "shortDescription"]);
  for (const key of ["name", "author", "summary", "shortDescription", "introImageUrl", "category", "platforms", "cost", "requirements", "limitations", "infoSource", "featured", "sourceDocUrl", "sourceCheckedAt"]) {
    if (different(current.fields[key], saved.fields[key])) {
      const value = string(current.fields[key]);
      fields[key] = optional.has(key) && !value ? null : value;
    }
  }
  if (different(current.fields.aliases, saved.fields.aliases)) fields.aliases = lines(string(current.fields.aliases));
  if (different(current.fields.tag0, saved.fields.tag0) || different(current.fields.tag1, saved.fields.tag1)) {
    fields.tags = [string(current.fields.tag0), string(current.fields.tag1)];
  }
  if (different(current.fields.install, saved.fields.install)) {
    const install = (current.fields.install ?? {}) as Fields;
    const command = string(install.command);
    const environment = string(install.environment);
    fields.install = command || environment ? { command, environment } : null;
  }
  let mapping: Record<string, unknown> | undefined;
  if (current.mapping && different(current.mapping, saved.mapping)) {
    const source = current.mapping;
    const npm = (source.npm ?? {}) as Fields;
    const repoId = String(source.repoId ?? "").trim();
    mapping = {
      repositoryUrl: source.repositoryUrl,
      repoId: repoId ? Number(repoId) : null,
      subpath: String(source.subpath ?? ""),
      files: lines(String(source.files ?? "")),
      npm: { state: npm.state, name: npm.state === "confirmed" ? npm.name : null, note: npm.note, checkedAt: npm.checkedAt },
      ...(source.documentation ? { documentation: source.documentation } : {}),
      ...(source.branch ? { branch: source.branch } : {}),
    };
  }
  let icon: Record<string, unknown> | undefined;
  if (current.icon && different(current.icon, saved.icon)) {
    const value = current.icon;
    icon = value.kind === "icon" ? { kind: value.kind, key: value.key } : {
      kind: value.kind, sha256: value.sha256, sourceUrl: value.sourceUrl,
      sourceLabel: value.sourceLabel, basis: value.basis, checkedAt: value.checkedAt,
    };
  }
  return { fields, ...(mapping ? { mapping } : {}), ...(icon ? { icon } : {}) };
}
