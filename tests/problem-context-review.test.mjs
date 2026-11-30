import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";

const root = resolve(import.meta.dirname, "..");
const tools = new Map();
bioproblemExtension({ registerTool: (tool) => tools.set(tool.name, tool), on: () => {}, appendEntry: () => {} });
const call = async (name, args) => {
  assert.ok(tools.has(name), `Missing ProblemUnderstander tool: ${name}`);
  return JSON.parse((await tools.get(name).execute("context-review-test", args)).content[0].text);
};
const pathFor = (id) => resolve(root, ".bioproblem/workspaces", id, "problem.json");
async function fixture(t) {
  const { problemId } = await call("bioproblem_create", { question: "Synthetic context-review fixture", contextFacts: [] });
  t.after(() => rmSync(resolve(root, ".bioproblem/workspaces", problemId), { recursive: true, force: true }));
  const { claimId } = await call("bioproblem_create_claim", { problemId, text: "TNFAIP3 changes IL23A under the stated cell context." });
  const { evidence } = await call("bioproblem_record_evidence", {
    problemId, claimId, claimText: "Synthetic Claim", evidenceText: "Synthetic source observation",
    sourceType: "paper", sourceId: "package:synthetic-context-fixture", locator: "Figure 1a",
    proposedStance: "partly_supports", experimentContext: "Primary macrophages; protein readout",
  });
  return { problemId, claimId, evidenceId: evidence.evidenceId };
}
const revise = (problemId, value) => call("bioproblem_update_context", {
  problemId, facts: [{ key: "cell_model", value, source: "file" }],
});
const read = (problemId) => call("bioproblem_read", { problemId });

test("read computes exact active and superseded counts without changing the saved state", async (t) => {
  const f = await fixture(t);
  const replacement = await call("bioproblem_record_evidence", {
    problemId: f.problemId, claimId: f.claimId, claimText: "Synthetic Claim", evidenceText: "Corrected synthetic source",
    sourceType: "paper", sourceId: "package:synthetic-context-fixture", locator: "Figure 1a", proposedStance: "unclear",
  });
  await call("bioproblem_supersede_evidence", { problemId: f.problemId, evidenceId: f.evidenceId,
    replacementEvidenceId: replacement.evidence.evidenceId, reason: "Wrong synthetic arm comparison" });
  const before = readFileSync(pathFor(f.problemId), "utf8");
  const state = await read(f.problemId);
  assert.deepEqual(state.summary.evidence, { total: 2, active: 1, superseded: 1 });
  assert.deepEqual(state.summary.claims, { total: 1, open: 1, needsContextReview: 0 });
  assert.equal(readFileSync(pathFor(f.problemId), "utf8"), before);
});

test("a context revision preserves source evidence but flags the prior Claim and evidence interpretation", async (t) => {
  const f = await fixture(t);
  let state = await read(f.problemId);
  assert.equal(state.claims[0].contextVersion, 1);
  assert.equal(state.evidence[0].contextVersion, 1);
  assert.equal(state.claimContext[0].evidence[0].applicability, "current_candidate");
  await revise(f.problemId, "THP-1-derived cells");
  state = await read(f.problemId);
  assert.equal(state.claimContext[0].requiresContextReview, true);
  assert.equal(state.claimContext[0].evidence[0].applicability, "pending_context_review");
  assert.equal(state.evidence[0].recordStatus, "active");
  assert.equal(state.evidence[0].locatorStatus, "locator_pending_review");
  assert.equal(state.claims[0].status, "open");
});

test("context review rejects stale, missing, duplicated, and cross-Claim evidence assessments", async (t) => {
  const f = await fixture(t);
  await revise(f.problemId, "THP-1-derived cells");
  const other = await call("bioproblem_create_claim", { problemId: f.problemId, text: "Another synthetic Claim" });
  const req = { problemId: f.problemId, claimId: f.claimId, contextVersion: 2, scope: "in_scope",
    reason: "Rechecked source model against revised background", evidenceAssessments: [
      { evidenceId: f.evidenceId, applicability: "not_applicable", reason: "Different cell model" },
    ] };
  const before = readFileSync(pathFor(f.problemId), "utf8");
  await assert.rejects(call("bioproblem_review_claim_context", { ...req, contextVersion: 1 }), /current context version/i);
  await assert.rejects(call("bioproblem_review_claim_context", { ...req, evidenceAssessments: [] }), /every active Evidence/i);
  await assert.rejects(call("bioproblem_review_claim_context", { ...req, evidenceAssessments: [...req.evidenceAssessments, ...req.evidenceAssessments] }), /every active Evidence/i);
  await assert.rejects(call("bioproblem_review_claim_context", { ...req, claimId: other.claimId }), /every active Evidence/i);
  assert.equal(readFileSync(pathFor(f.problemId), "utf8"), before);
});

test("explicit applicability review is versioned, remains provisional, and becomes stale after another revision", async (t) => {
  const f = await fixture(t);
  await revise(f.problemId, "THP-1-derived cells");
  await call("bioproblem_review_claim_context", { problemId: f.problemId, claimId: f.claimId,
    contextVersion: 2, scope: "in_scope", reason: "The research question continues, but the source model differs",
    evidenceAssessments: [{ evidenceId: f.evidenceId, applicability: "not_applicable", reason: "Primary-cell evidence does not directly match THP-1" }] });
  let state = await read(f.problemId);
  assert.equal(state.claimContext[0].requiresContextReview, false);
  assert.equal(state.claimContext[0].evidence[0].applicability, "not_applicable");
  assert.equal(state.claims[0].status, "open");
  assert.equal(state.evidence[0].locatorStatus, "locator_pending_review");
  assert.equal(state.claims[0].contextReviews.length, 1);
  await revise(f.problemId, "Primary macrophages, revised stimulus");
  state = await read(f.problemId);
  assert.equal(state.claimContext[0].requiresContextReview, true);
  assert.equal(state.claimContext[0].evidence[0].applicability, "pending_context_review");
  assert.equal(state.claims[0].contextReviews[0].contextVersion, 2);
  await call("bioproblem_review_claim_context", { problemId: f.problemId, claimId: f.claimId,
    contextVersion: 3, scope: "in_scope", reason: "Explicit synthetic applicability reassessment",
    evidenceAssessments: [{ evidenceId: f.evidenceId, applicability: "applicable", reason: "Assumed matching conditions in this synthetic fixture" }] });
  state = await read(f.problemId);
  assert.deepEqual(state.contextEligibleEvidenceIds, [f.evidenceId]);
  assert.equal(state.claims[0].contextReviews.length, 2);
  assert.equal(state.evidence[0].locatorStatus, "locator_pending_review");
  await call("bioproblem_review_claim_context", { problemId: f.problemId, claimId: f.claimId,
    contextVersion: 3, scope: "out_of_scope", reason: "Researcher narrows the question; preserve the older Claim",
    evidenceAssessments: [{ evidenceId: f.evidenceId, applicability: "uncertain", reason: "Synthetic scope narrowing" }] });
  state = await read(f.problemId);
  assert.deepEqual(state.contextEligibleEvidenceIds, []);
  assert.equal(state.evidence[0].recordStatus, "active");
});

test("legacy records with no context binding require review without inferred or backfilled provenance", async (t) => {
  const f = await fixture(t);
  const legacy = JSON.parse(readFileSync(pathFor(f.problemId), "utf8"));
  delete legacy.claims[0].contextVersion;
  delete legacy.evidence[0].contextVersion;
  writeFileSync(pathFor(f.problemId), JSON.stringify(legacy));
  const before = readFileSync(pathFor(f.problemId), "utf8");
  const state = await read(f.problemId);
  assert.equal(state.claimContext[0].assessedContextVersion, null);
  assert.equal(state.claimContext[0].requiresContextReview, true);
  assert.equal(state.claimContext[0].evidence[0].applicability, "pending_context_review");
  assert.equal(readFileSync(pathFor(f.problemId), "utf8"), before);
});
