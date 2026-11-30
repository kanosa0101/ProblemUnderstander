import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tools = new Map();
bioproblemExtension({
  registerTool: (tool) => tools.set(tool.name, tool),
  on: () => () => {},
  appendEntry: () => {},
});

async function createProblem() {
  const created = await tools.get("bioproblem_create").execute("test", {
    question: "Evidence correction test",
    entities: [],
    contextFacts: [],
  });
  return created.details.problemId;
}

function readState(problemId) {
  return JSON.parse(readFileSync(resolve(projectRoot, ".bioproblem", "workspaces", problemId, "problem.json"), "utf8"));
}

function cleanup(problemId) {
  rmSync(resolve(projectRoot, ".bioproblem", "workspaces", problemId), { recursive: true, force: true });
}

function evidenceInput(problemId, claimId, evidenceText) {
  return {
    problemId,
    claimId,
    claimText: "The claim remains open pending review.",
    evidenceText,
    sourceType: "paper",
    sourceId: "10.1016/j.heliyon.2022.e08887",
    locator: "printed page 10, Results 3.11, Figure 10",
    locatorType: "figure_panel",
    proposedStance: "partly_supports",
    paperAgentStatus: "evidence_found",
    experimentContext: "Human MDM; LPS then R848; IL-23 lysate ELISA.",
    limitations: ["Locator pending review."],
  };
}

test("supersedes an incorrect evidence record while retaining an auditable history", async () => {
  const problemId = await createProblem();
  try {
    const claim = await tools.get("bioproblem_create_claim").execute("test", {
      problemId,
      text: "TNFAIP3 knockdown changes IL-23 after LPS then R848.",
    });
    const claimId = claim.details.claimId;
    const oldRecord = await tools.get("bioproblem_record_evidence").execute(
      "test",
      evidenceInput(problemId, claimId, "Initial interpretation, later found to compare the wrong bars."),
    );
    const correctedRecord = await tools.get("bioproblem_record_evidence").execute(
      "test",
      evidenceInput(problemId, claimId, "Corrected comparison; exact pair has no printed significance bracket."),
    );

    await tools.get("bioproblem_supersede_evidence").execute("test", {
      problemId,
      evidenceId: oldRecord.details.evidenceId,
      replacementEvidenceId: correctedRecord.details.evidenceId,
      reason: "The initial record compared the wrong treatment arms.",
    });

    const state = readState(problemId);
    const oldSaved = state.evidence.find((item) => item.evidenceId === oldRecord.details.evidenceId);
    const newSaved = state.evidence.find((item) => item.evidenceId === correctedRecord.details.evidenceId);
    assert.equal(oldSaved.recordStatus, "superseded");
    assert.equal(oldSaved.supersededByEvidenceId, correctedRecord.details.evidenceId);
    assert.equal(oldSaved.supersessionReason, "The initial record compared the wrong treatment arms.");
    assert.equal(newSaved.recordStatus, "active");
    assert.match(oldSaved.locatorStatus, /pending_review/);

    const report = await tools.get("bioproblem_export_report").execute("test", { problemId, audience: "audit" });
    const markdown = readFileSync(report.details.reportPath, "utf8");
    assert.match(markdown, new RegExp(`Superseded by: ${correctedRecord.details.evidenceId}`));
    assert.match(markdown, /The initial record compared the wrong treatment arms\./);
  } finally {
    cleanup(problemId);
  }
});

test("rejects supersession across Claims and leaves evidence unchanged", async () => {
  const problemId = await createProblem();
  try {
    const claimA = await tools.get("bioproblem_create_claim").execute("test", { problemId, text: "Claim A" });
    const claimB = await tools.get("bioproblem_create_claim").execute("test", { problemId, text: "Claim B" });
    const oldRecord = await tools.get("bioproblem_record_evidence").execute(
      "test",
      evidenceInput(problemId, claimA.details.claimId, "Old evidence."),
    );
    const otherRecord = await tools.get("bioproblem_record_evidence").execute(
      "test",
      evidenceInput(problemId, claimB.details.claimId, "Unrelated evidence."),
    );

    await assert.rejects(
      tools.get("bioproblem_supersede_evidence").execute("test", {
        problemId,
        evidenceId: oldRecord.details.evidenceId,
        replacementEvidenceId: otherRecord.details.evidenceId,
        reason: "Must not cross Claims.",
      }),
      /same Claim/,
    );
    const state = readState(problemId);
    assert.equal(state.evidence.find((item) => item.evidenceId === oldRecord.details.evidenceId).recordStatus ?? "active", "active");
  } finally {
    cleanup(problemId);
  }
});
