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

async function createTestProblem() {
  const created = await tools.get("bioproblem_create").execute("test", {
    question: "Status validation test",
    entities: [],
    contextFacts: [],
  });
  return created.details.problemId;
}

function readState(problemId) {
  const path = resolve(projectRoot, ".bioproblem", "workspaces", problemId, "problem.json");
  return JSON.parse(readFileSync(path, "utf8"));
}

function removeTestProblem(problemId) {
  if (/^bp_[a-f0-9]{32}$/.test(problemId)) {
    rmSync(resolve(projectRoot, ".bioproblem", "workspaces", problemId), { recursive: true, force: true });
  }
}

function evidenceInput(problemId, paperAgentStatus) {
  return {
    problemId,
    claimText: "A paper-method claim",
    evidenceText: "A located method description",
    sourceType: "paper",
    sourceId: "10.1038/s41592-025-02748-6",
    locator: "Methods, section 1",
    locatorType: "section_heading",
    proposedStance: "supports",
    paperAgentStatus,
  };
}

test("rejects an unknown paper-agent status without persisting evidence", async () => {
  const problemId = await createTestProblem();
  try {
    await assert.rejects(
      tools.get("bioproblem_record_evidence").execute("test", evidenceInput(problemId, "direct_evidence")),
      /Unsupported paper-agent status/,
    );
    assert.equal(readState(problemId).evidence.length, 0);
  } finally {
    removeTestProblem(problemId);
  }
});

test("persists an accepted paper-agent status with its evidence", async () => {
  const problemId = await createTestProblem();
  try {
    await tools.get("bioproblem_record_evidence").execute("test", evidenceInput(problemId, "evidence_found"));
    assert.equal(readState(problemId).evidence[0].paperAgentStatus, "evidence_found");
  } finally {
    removeTestProblem(problemId);
  }
});
