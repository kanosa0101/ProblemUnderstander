import { createHash } from "node:crypto";

type RecordValue = Record<string, any>;
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

// Claims can be associated later; they do not alter the scientific computation.
export function methodRunSignature(run: RecordValue): string {
  return createHash("sha256").update(JSON.stringify(canonical({ problemId: run.problemId,
    contextVersion: run.contextVersion, query: run.query, provenance: run.provenance }))).digest("hex");
}

export function matchingMethodRun(runs: RecordValue[], proposed: RecordValue, verifyOutputs: (run: RecordValue) => unknown[]): RecordValue | undefined {
  const signature = methodRunSignature(proposed);
  return [...runs].reverse().find(run => {
    if (run.operation !== "paper_method" || run.status !== "completed" || methodRunSignature(run) !== signature) return false;
    try { return verifyOutputs(run).length > 0; } catch { return false; }
  });
}
