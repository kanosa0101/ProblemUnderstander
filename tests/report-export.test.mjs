import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tools = new Map();
const handlers = new Map();
bioproblemExtension({
  registerTool: (tool) => tools.set(tool.name, tool),
  on: (name, handler) => handlers.set(name, handler),
  appendEntry: () => {},
});

test("exports an audit report and rejects researcher output without registered provenance", async () => {
  const problemId = `bp_${randomUUID().replaceAll("-", "")}`;
  const workspace = resolve(projectRoot, ".bioproblem", "workspaces", problemId);
  const state = {
    schemaVersion: 1,
    problemId,
    question: "Which response is consistent with the observed gene change?",
    entities: ["TP53"],
    contextVersion: 2,
    contextHistory: [],
    contextFacts: [
      { key: "organism", value: "Homo sapiens", source: "user", recordedAt: "2026-10-08T00:00:00.000Z" },
      { key: "treatment_duration", value: "unknown", source: "user", recordedAt: "2026-10-08T00:00:00.000Z" },
    ],
    claims: [{ claimId: "cl_test", text: "The workflow describes database-based verification.", status: "open", createdAt: "2026-10-08T00:00:00.000Z" }],
    evidence: [{
      evidenceId: "ev_test",
      claimId: "cl_test",
      evidenceText: "The paper reports a method workflow.",
      sourceType: "paper",
      sourceId: "10.1000/example",
      locator: "Methods, section 2, paragraph 1",
      locatorType: "section_heading",
      locatorStatus: "locator_pending_review",
      proposedStance: "supports",
      paperAgentStatus: "evidence_found",
      experimentContext: "Method description; no biological experiment claim.",
      limitations: ["Locator awaits expert review."],
      recordedAt: "2026-10-08T00:00:00.000Z",
    }],
    toolRuns: [{
      toolRunId: "run_test",
      observedAt: "2026-10-08T00:00:00.000Z",
      operation: "gene_summary",
      query: { geneName: "TP53", species: "Homo" },
      source: "NCBI Gene",
      sourceUrl: "https://example.org/database-record",
      status: "ok",
      data: { summary: "Synthetic database summary for report fixture." },
    }],
    createdAt: "2026-10-08T00:00:00.000Z",
    updatedAt: "2026-10-08T00:00:00.000Z",
  };

  mkdirSync(workspace, { recursive: true });
  writeFileSync(resolve(workspace, "problem.json"), `${JSON.stringify(state, null, 2)}\n`, "utf8");
  try {
    await assert.rejects(tools.get("bioproblem_export_report").execute("test", { problemId }), /prepare.*reply|prepared.*reply/i);
    const output = await tools.get("bioproblem_export_report").execute("test", { problemId, audience: "audit" });
    const { reportPath } = output.details;
    const report = readFileSync(reportPath, "utf8");

    assert.equal(output.details.problemId, problemId);
    assert.equal(dirname(reportPath), resolve(workspace, "reports"));
    assert.match(report, /# ProblemUnderstander Research Record/);
    assert.match(report, /Homo sapiens/);
    assert.match(report, /treatment_duration.*unknown/);
    assert.match(report, /cl_test/);
    assert.match(report, /ev_test/);
    assert.match(report, /10\.1000\/example/);
    assert.match(report, /Methods, section 2, paragraph 1/);
    assert.match(report, /locator_pending_review/);
    assert.match(report, /run_test/);
    assert.match(report, /NCBI Gene/);
    assert.match(report, /Synthetic database summary for report fixture\./);
    const brief = await tools.get('bioproblem_read').execute('test', { problemId, view: 'summary' });
    const briefState = JSON.parse(brief.content[0].text);
    assert.equal(briefState.toolRuns[0].data, undefined);
    assert.equal(briefState.toolRuns[0].source, 'NCBI Gene');
    assert.equal(briefState.toolRuns[0].toolRunId, 'run_test');
    assert.equal(briefState.evidence[0].locator, 'Methods, section 2, paragraph 1');
    assert.equal(briefState.detailsOmitted, true);
    await assert.rejects(tools.get('bioproblem_prepare_reply').execute('test', {
      problemId, contextVersion: 2,
      statements: [{ claimId: 'cl_test', text: 'The paper describes a verification workflow.',
        use: 'source_boundary', evidenceIds: ['ev_test'] }],
    }), /registered resource-ready Paper Agent/);
    await assert.rejects(tools.get('bioproblem_export_report').execute('test', { problemId }), /prepare.*reply|prepared.*reply/i);
    assert.deepEqual(JSON.parse(readFileSync(resolve(workspace, "problem.json"), "utf8")), state);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
