import type { Sample } from "./http";
import { deferred } from "./http";

export type Outcome = "ok" | "not-modified" | "failed" | "skipped" | "deferred";
type Row = { operation: string; source: string; target: string; status: Outcome; errorCode?: string; retained?: boolean };

export class Report {
  readonly rows: Row[] = [];
  readonly discovery: {
    source: string; query: string; page: number; cursor: number;
    returned: number; added: number; repeated: number; total: number | null;
    incomplete: boolean; truncated: boolean; reason?: string; skipped: Record<string, number>;
  }[] = [];
  imported = 0;

  record(operation: string, source: string, target: string, result: Sample<unknown>) {
    this.rows.push({
      operation, source, target,
      status: result.status === "error" ? deferred(result.errorCode ?? "") ? "deferred" : "failed" : result.status,
      errorCode: result.errorCode ?? undefined,
      retained: result.status === "error" ? result.value !== null : undefined,
    });
  }

  skip(operation: string, source: string, target: string, reason: string, pending = false) {
    this.rows.push({ operation, source, target, status: pending ? "deferred" : "skipped", errorCode: reason });
  }

  totals() {
    const counts: Record<string, Record<Outcome, number>> = {};
    for (const { source, status } of this.rows) {
      const row = counts[source] ??= { ok: 0, "not-modified": 0, failed: 0, skipped: 0, deferred: 0 };
      row[status]++;
    }
    return counts;
  }
}
