type Outcomes = Record<string, { failed: number; deferred: number }>;

export function collectionResult(before: string, after: string, outcomes: Outcomes) {
  if (Object.values(outcomes).some(row => row.failed || row.deferred)) return "partial";
  return before === after ? "unchanged" : "changed";
}
