import { Type } from "typebox";

export const methodAssessmentSchema = Type.Object({
  assessmentStatus: Type.Union([Type.Literal("complete"), Type.Literal("partial")]),
  checkedSources: Type.Array(Type.Object({
    kind: Type.Union([Type.Literal("methods"), Type.Literal("availability"), Type.Literal("supplements"), Type.Literal("implementation")]),
    source: Type.String({ minLength: 1, maxLength: 2000 }), locator: Type.String({ minLength: 1, maxLength: 1000 }),
    status: Type.Union([Type.Literal("inspected"), Type.Literal("inaccessible"), Type.Literal("not_checked")]),
    observation: Type.String({ minLength: 1, maxLength: 2000 }),
  }), { minItems: 1, maxItems: 40 }),
  operations: Type.Array(Type.Object({
    name: Type.String({ minLength: 1, maxLength: 128 }),
    decision: Type.Union([Type.Literal("build_now"), Type.Literal("reuse"), Type.Literal("defer"), Type.Literal("unavailable")]),
    sourceEntrypoint: Type.String({ minLength: 1, maxLength: 2000 }),
    inputsAndExamples: Type.String({ minLength: 1, maxLength: 2000 }),
    reason: Type.String({ minLength: 1, maxLength: 2000 }), laterTrigger: Type.String({ minLength: 1, maxLength: 2000 }),
    toolName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  }), { maxItems: 40 }),
  summary: Type.String({ minLength: 1, maxLength: 2000 }),
});

export interface MethodAssessment {
  paperAgentId: string; paperId: string; manifestSha256: string; contextVersion: number; recordedAt: string;
  assessmentStatus: "complete" | "partial";
  checkedSources: Array<{ kind: string; source: string; locator: string; status: string; observation: string }>;
  operations: Array<{ name: string; decision: string; sourceEntrypoint: string; inputsAndExamples: string;
    reason: string; laterTrigger: string; toolName?: string }>;
  summary: string;
}

export function validateMethodAssessment(input: Pick<MethodAssessment, "assessmentStatus" | "checkedSources" | "operations" | "summary">) {
  if (!input.summary.trim() || !input.checkedSources.length) throw new Error("Method assessment requires checked sources and a scoped summary.");
  const required = ["methods", "availability", "supplements", "implementation"];
  const fullyInspected = required.every(kind => input.checkedSources.some(s => s.kind === kind && s.status === "inspected"))
    && input.checkedSources.every(s => s.status === "inspected");
  if (input.assessmentStatus === "complete" && !fullyInspected) throw new Error("Complete assessment requires inspected Methods, availability, supplementary inventory and implementation discovery; otherwise record partial/defer.");
  if (input.assessmentStatus === "partial" && (!input.operations.some(op => op.decision === "defer") || input.operations.some(op => op.decision === "unavailable"))) {
    throw new Error("Partial assessment must preserve a deferred candidate or unfinished discovery step; unknown availability cannot become unavailable. Known build/reuse candidates may proceed separately.");
  }
  for (const op of input.operations) {
    if (!op.reason.trim() || !op.laterTrigger.trim() || !op.sourceEntrypoint.trim() || !op.inputsAndExamples.trim()) throw new Error("Each method decision needs source/input status, reason and later trigger.");
    if (["build_now", "reuse"].includes(op.decision) && !op.toolName?.trim()) throw new Error("build_now/reuse requires the intended registered toolName.");
  }
}

// This reports declared preparation and registered tool coverage, not scientific truth.
export function methodPreparationStatus(state: { contextVersion: number; paperAgents?: Record<string, any>[]; methodAssessments?: MethodAssessment[] }) {
  const missing: string[] = [], pending: Array<{ paperAgentId: string; toolName: string }> = [];
  let gaps = 0;
  for (const agent of state.paperAgents ?? []) {
    const assessment = state.methodAssessments?.findLast(a => a.paperAgentId === agent.paperAgentId
      && a.paperId === agent.paperId && a.manifestSha256 === agent.manifestSha256 && a.contextVersion === state.contextVersion);
    if (!assessment) { missing.push(agent.paperAgentId); continue; }
    gaps += assessment.operations.filter(op => ["defer", "unavailable"].includes(op.decision)).length;
    for (const op of assessment.operations.filter(op => ["build_now", "reuse"].includes(op.decision))) {
      if (agent.executableMethodStatus !== "validated" || !agent.methodToolNames?.includes(op.toolName)) pending.push({ paperAgentId: agent.paperAgentId, toolName: op.toolName! });
    }
  }
  return { status: missing.length ? "assessment_missing" : pending.length ? "method_build_pending" : gaps ? "recorded_with_gaps"
    : state.paperAgents?.length ? "assessments_recorded" : "no_papers_bound", missingPaperAgentIds: missing, pendingTools: pending, deferredOrUnavailableOperations: gaps };
}
