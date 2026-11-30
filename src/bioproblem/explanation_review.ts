import { createHash } from "node:crypto";

export interface InferencePremise {
  claimId: string; text: string; evidenceIds?: string[]; toolRunIds?: string[];
}
export interface ReviewedStatement extends InferencePremise {
  use: string; premises?: InferencePremise[];
}
export interface ExplanationReviewInput {
  statement: ReviewedStatement;
  initialText: string;
  sourceChecks: Array<{ sourceRecordId: string; observation: string; comparator: string;
    readout: string; statisticalMeaning: string; scope: string;
    verdict: "supports" | "boundary" | "gap" | "contradicts"; reason: string }>;
  revisionReason: string;
  recheckedText: string;
  recheckReason: string;
  limitations: string[];
}
export interface OnePassReplyReviewInput {
  statement: ReviewedStatement;
  rationale: string;
  sourceChecks: Array<{ sourceRecordId: string; observation: string; relevance: string;
    verdict: "supports" | "boundary" | "gap" | "contradicts" }>;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function statementBindings(statement: ReviewedStatement) {
  if (statement.premises !== undefined) {
    if (statement.use !== "inference") throw new Error("Explicit premises are only allowed for inference.");
    if (!Array.isArray(statement.premises) || !statement.premises.length) throw new Error("Inference premises must not be empty.");
    for (const premise of statement.premises) {
      if (!premise.claimId?.trim() || !premise.text?.trim()) throw new Error("Each inference premise requires a Claim and factual text.");
      if (!(premise.evidenceIds?.length || premise.toolRunIds?.length)) throw new Error("Each inference premise requires a persisted source binding.");
    }
  }
  return [{ claimId: statement.claimId, evidenceIds: statement.evidenceIds, toolRunIds: statement.toolRunIds, explicitPremise: false },
    ...(statement.premises ?? []).map(premise => ({ ...premise, explicitPremise: true }))];
}
export function statementSourceIds(statement: ReviewedStatement) {
  const bindings = statementBindings(statement);
  return { evidenceIds: [...new Set(bindings.flatMap(item => item.evidenceIds ?? []))],
    toolRunIds: [...new Set(bindings.flatMap(item => item.toolRunIds ?? []))] };
}
export function statementFingerprint(statement: ReviewedStatement): string {
  return hash({ claimId: statement.claimId, text: statement.text, use: statement.use,
    evidenceIds: [...new Set(statement.evidenceIds ?? [])].sort(), toolRunIds: [...new Set(statement.toolRunIds ?? [])].sort(),
    ...(statement.premises === undefined ? {} : { premises: statement.premises.map(premise => ({ claimId: premise.claimId,
      text: premise.text, evidenceIds: [...new Set(premise.evidenceIds ?? [])].sort(), toolRunIds: [...new Set(premise.toolRunIds ?? [])].sort() })) }) });
}
export function reviewSourceFingerprint(state: Record<string, unknown>): string {
  // Completion bookkeeping does not alter the reviewed source or its scope.
  // Query validity is checked separately when preparing the reply.
  const paperAgents = Array.isArray(state.paperAgents)
    ? state.paperAgents.map(({ paperQueries, ...agent }) => agent) : state.paperAgents;
  return hash({ contextVersion: state.contextVersion, question: state.question, contextFacts: state.contextFacts,
    claims: state.claims, evidence: state.evidence, toolRuns: state.toolRuns, paperAgents });
}
export function validateExplanationReview(input: ExplanationReviewInput): void {
  const required = (value: string, field: string) => {
    if (typeof value !== "string" || !value.trim()) throw new Error(`Explanation review requires ${field}.`);
  };
  required(input.initialText, "initialText");
  required(input.statement.text, "final statement");
  required(input.revisionReason, "revision or retention reason");
  required(input.recheckReason, "recheck reason");
  if (input.recheckedText !== input.statement.text) throw new Error("Recheck must cover the exact revised final text.");
  const sources = statementSourceIds(input.statement);
  const ids = [...new Set([...sources.evidenceIds, ...sources.toolRunIds])].sort();
  const checked = input.sourceChecks.map((check) => check.sourceRecordId).sort();
  if (!ids.length) {
    if (input.statement.use !== "evidence_gap" || input.sourceChecks.length) {
      throw new Error("A source-free explanation review is allowed only for an evidence-gap statement with no source checks.");
    }
  } else if (JSON.stringify(ids) !== JSON.stringify(checked)) {
    const uniqueChecked = [...new Set(checked)];
    const missing = ids.filter((id) => !uniqueChecked.includes(id));
    const unexpected = uniqueChecked.filter((id) => !ids.includes(id));
    const duplicates = checked.filter((id, index) => checked.indexOf(id) !== index);
    throw new Error(`Review source checks must cover every bound source exactly once (missing: ${missing.join(", ") || "none"}; unexpected: ${unexpected.join(", ") || "none"}; duplicates: ${[...new Set(duplicates)].join(", ") || "none"}).`);
  }
  for (const check of input.sourceChecks) {
    for (const field of ["observation", "comparator", "readout", "statisticalMeaning", "scope", "reason"] as const) required(check[field], field);
    if (!["supports", "boundary", "gap"].includes(check.verdict)) throw new Error("Unresolved contradiction in final explanation; revise and recheck first.");
  }
}

export function validateOnePassReplyReview(input: OnePassReplyReviewInput): void {
  if (!input.rationale.trim()) throw new Error("Reply review requires a short source-check rationale.");
  const sources = statementSourceIds(input.statement);
  const ids = [...new Set([...sources.evidenceIds, ...sources.toolRunIds])].sort();
  const checked = input.sourceChecks.map((check) => check.sourceRecordId).sort();
  if (!ids.length) {
    if (input.statement.use !== "evidence_gap" || input.sourceChecks.length) {
      throw new Error("A source-free reply check is allowed only for an evidence-gap statement.");
    }
  } else if (JSON.stringify(ids) !== JSON.stringify(checked)) {
    throw new Error("Reply review must check every bound source exactly once.");
  }
  for (const check of input.sourceChecks) {
    if (!check.observation.trim()) throw new Error("Reply review requires the source observation.");
    if (!check.relevance.trim()) throw new Error("Reply review requires a short relevance note.");
    if (!["supports", "boundary", "gap"].includes(check.verdict)) {
      throw new Error("Resolve a source contradiction before preparing the answer.");
    }
  }
}
