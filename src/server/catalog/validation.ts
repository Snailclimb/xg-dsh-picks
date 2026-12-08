import { z } from "zod";
import {
  directoryGroups,
  editorialContent,
  editorialDraftContent,
  editorialRecord,
  identity as identitySchema,
  mapping as mappingSchema,
  type Editorial,
  type Identity,
} from "../../../scripts/data/schema";

export const serverOwnedFields = ["id", "candidateId", "publicationStatus", "verification"] as const;
export const groupDraftShape = directoryGroups.element;
export type GroupDraft = z.infer<typeof groupDraftShape>;

export function zodIssues(error: z.ZodError, prefix = "") {
  return error.issues.map((issue) => ({
    path: prefix + issue.path.map(String).join("."),
    message: issue.message,
  }));
}

export function validationError(issues: { path: string; message: string }[]) {
  return { issues };
}

/** Stable candidate identity used for de-duplication and manual entry. */
export function candidateIdentityKey(identity: Identity, npmPackages: readonly string[] = []) {
  const subpath = identity.subpath ?? "";
  if (identity.repoId !== null) return "repo:" + identity.repoId + ":" + subpath;
  if (identity.repositoryUrl) return "url:" + identity.repositoryUrl.toLowerCase() + ":" + subpath;
  const pkg = npmPackages[0];
  return pkg ? "npm:" + pkg.toLowerCase() + ":" + subpath : null;
}

/** Discovery can know a repo ID before the canonical URL (or the reverse). */
export function candidateLookupKeys(identity: Identity, npmPackages: readonly string[] = []) {
  const subpath = identity.subpath ?? "";
  const keys = new Set<string>();
  if (identity.repoId !== null) keys.add("repo:" + identity.repoId + ":" + subpath);
  if (identity.repositoryUrl) keys.add("url:" + identity.repositoryUrl.toLowerCase() + ":" + subpath);
  runCandidates(npmPackages, subpath, keys);
  return [...keys];
}

function runCandidates(npmPackages: readonly string[], subpath: string, keys: Set<string>) {
  for (const pkg of npmPackages) keys.add("npm:" + pkg.toLowerCase() + ":" + subpath);
}

export function parseIdentity(value: unknown): Identity {
  return identitySchema.parse(value);
}

export function parseMapping(value: unknown) {
  return mappingSchema.parse(value);
}

/** Strip server-owned fields before validating an editor payload. */
const clearableFields = new Set(["featured", "sourceDocUrl", "install", "introImageUrl", "shortDescription"]);

export function editorFields(input: unknown) {
  const source = input !== null && typeof input === "object" && !Array.isArray(input)
    ? { ...(input as Record<string, unknown>) } : {};
  for (const key of serverOwnedFields) delete source[key];
  const cleared: Record<string, null> = {};
  for (const key of clearableFields) {
    if (source[key] === null) {
      cleared[key] = null;
      delete source[key];
    }
  }
  return { ...editorialDraftContent.parse(source), ...cleared };
}

export function mergeDraftFields(current: unknown, patch: unknown) {
  const base = current !== null && typeof current === "object" && !Array.isArray(current)
    ? { ...(current as Record<string, unknown>) } : {};
  const changes = editorFields(patch);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null && clearableFields.has(key)) delete base[key];
    else base[key] = value;
  }
  return base;
}

export type FullRecordInput = {
  id: string;
  candidateId: string;
  publicationStatus: "draft" | "published" | "unpublished";
  fields: unknown;
  mapping: unknown;
};

export function composeEditorial(input: FullRecordInput): Editorial {
  const fields = input.fields !== null && typeof input.fields === "object" ? input.fields as Record<string, unknown> : {};
  return editorialRecord.parse({
    ...fields,
    id: input.id,
    candidateId: input.candidateId,
    publicationStatus: input.publicationStatus,
    verification: "已收录",
    mapping: input.mapping,
  });
}

/** A draft is ready when the full editorial content and mapping validate. */
export function checkReadyDraft(input: Omit<FullRecordInput, "publicationStatus">) {
  const fields = input.fields !== null && typeof input.fields === "object" ? input.fields as Record<string, unknown> : {};
  const issues: { path: string; message: string }[] = [];
  const content = editorialContent.safeParse({
    ...fields, id: input.id, verification: "已收录",
  });
  if (!content.success) issues.push(...zodIssues(content.error));
  const mapping = mappingSchema.safeParse(input.mapping ?? null);
  if (!mapping.success) issues.push(...zodIssues(mapping.error, "mapping."));
  return { ok: issues.length === 0, issues };
}

export function parseGroupDraft(value: unknown): GroupDraft {
  return groupDraftShape.parse(value);
}

export function parseCandidateInput(value: unknown) {
  return z.strictObject({
    identity: identitySchema,
    npmPackages: z.array(z.string()).max(20).optional(),
    summary: z.string().max(3000).optional(),
    topics: z.array(z.string()).max(100).optional(),
    origins: z.array(z.unknown()).min(1).optional(),
  }).parse(value);
}

export function publishedIds(entries: readonly Editorial[]) {
  return entries.filter(({ publicationStatus }) => publicationStatus === "published").map(({ id }) => id);
}
