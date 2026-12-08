import { createHash } from "node:crypto";
import type { Identity } from "../../../scripts/data/schema";
import { candidateLookupKeys } from "./validation";

export const catalogErasureLockKey = 1_145_811_764;

export function erasedDigest(scope: "plugin" | "candidate" | "identity", id: string) {
  return createHash("sha256").update(scope + ":" + id).digest("hex");
}

export function erasedCandidateDigests(id: string, identity: Identity, npmPackages: readonly string[]) {
  return [erasedDigest("candidate", id), ...candidateLookupKeys(identity, npmPackages).map(key => erasedDigest("identity", key))];
}
