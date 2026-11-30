import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

process.env.BIOPROBLEM_SYNTHETIC_TEST_RUN_ID = "paper-method-input-contract-unit";

const { default: bioproblemExtension } = await import("../src/bioproblem/extension.ts");
const root = resolve(import.meta.dirname, "..");
const tools = new Map();
bioproblemExtension({ registerTool: (tool) => tools.set(tool.name, tool), on: () => {}, appendEntry: () => {} });

function call(name, args, context) {
  assert.ok(tools.has(name), `Missing tool: ${name}`);
  return tools.get(name).execute("method-input-contract-test", args, undefined, undefined, context);
}

function writeJson(path, value) {
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(path, contents, "utf8");
  return createHash("sha256").update(contents).digest("hex");
}

test("method runner maps logical Problem input names to their opaque container mounts", async () => {
  const runtime = await import("../src/bioproblem/paper_agents/runtime.ts");
  assert.equal(typeof runtime.bindPaperMethodInputArguments, "function");
  const args = { seurat_rds: "public/pbmc.rds", nested: ["metadata.tsv", "case"],
    profiles: [{ logical_name: "metadata.tsv", file_path: "metadata.tsv" }] };
  const bound = runtime.bindPaperMethodInputArguments(args, [
    { path: "", logicalName: "public/pbmc.rds", containerPath: "/bioproblem/inputs/input-01.rds" },
    { path: "", logicalName: "metadata.tsv", containerPath: "/bioproblem/inputs/input-02.tsv" },
  ]);
  assert.deepEqual(bound, {
    seurat_rds: "/bioproblem/inputs/input-01.rds",
    nested: ["/bioproblem/inputs/input-02.tsv", "case"],
    profiles: [{ logical_name: "metadata.tsv", file_path: "/bioproblem/inputs/input-02.tsv" }],
  });
  assert.deepEqual(args, { seurat_rds: "public/pbmc.rds", nested: ["metadata.tsv", "case"],
    profiles: [{ logical_name: "metadata.tsv", file_path: "metadata.tsv" }] });
});

test("paper-method tool schema explains input names and file-argument mapping", () => {
  const tool = tools.get("bioproblem_run_paper_method");
  assert.match(tool.description, /Problem inputs/i);
  assert.match(tool.parameters.properties.inputFiles.items.description, /relative paths/i);
  assert.match(tool.parameters.properties.argumentsJson.description, /same logical filename/i);
});

test("internal input mapping metadata follows the MCP input schema", async () => {
  const { bindPaperMethodInputArguments } = await import("../src/bioproblem/paper_agents/runtime.ts");
  const mounts = [{ path: "", logicalName: "variants.tsv", containerPath: "/bioproblem/inputs/input-01.tsv" }];
  const args = { variants_path: "variants.tsv" };
  const closed = bindPaperMethodInputArguments(args, mounts, {
    properties: { variants_path: { type: "string" } }, additionalProperties: false,
  });
  assert.deepEqual(closed, { variants_path: "/bioproblem/inputs/input-01.tsv" });
  for (const schema of [
    { properties: { bioproblem_input_files: { type: "object" } }, additionalProperties: false },
    { additionalProperties: true },
  ]) {
    assert.deepEqual(bindPaperMethodInputArguments(args, mounts, schema), {
      variants_path: "/bioproblem/inputs/input-01.tsv",
      bioproblem_input_files: { "variants.tsv": "/bioproblem/inputs/input-01.tsv" },
    });
  }
  assert.deepEqual(args, { variants_path: "variants.tsv" });
});

test("a bad Problem input path is saved as a failed Claim-linked ToolRun", async (t) => {
  const { problemId } = JSON.parse((await call("bioproblem_create", { question: "Synthetic method input failure fixture" })).content[0].text);
  const workspace = resolve(root, ".bioproblem/workspaces", problemId);
  const agentId = `pa_input_contract_${randomUUID().replaceAll("-", "")}`;
  const agentDirectory = resolve(root, ".bioproblem/paper-agents", agentId);
  t.after(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(agentDirectory, { recursive: true, force: true });
  });
  mkdirSync(resolve(workspace, "inputs"), { recursive: true });

  const { claimId } = JSON.parse((await call("bioproblem_create_claim", {
    problemId,
    text: "Synthetic method output Claim for input-path logging test",
  })).content[0].text);
  mkdirSync(agentDirectory, { recursive: true });
  const comparisonPath = resolve(agentDirectory, "comparison.json");
  const independentPath = resolve(agentDirectory, "independent.json");
  const comparisonSha = writeJson(comparisonPath, {
    schemaVersion: 1,
    paperAgentId: agentId,
    toolName: "synthetic_method",
    sourceRevision: "testref",
    status: "passed",
    testCaseCount: 1,
  });
  const independentSha = writeJson(independentPath, {
    schemaVersion: 1,
    paperAgentId: agentId,
    sourceRevision: "testref",
    status: "passed",
    verificationMode: "source_and_artifact_review",
    verifiedToolNames: ["synthetic_method"],
  });
  const validation = {
    schemaVersion: 1,
    paperAgentId: agentId,
    sourceRepository: "https://example.org/synthetic-method",
    sourceRevision: "testref",
    dockerImageDigest: `sha256:${"a".repeat(64)}`,
    overallStatus: "passed",
    toolResults: [{
      toolName: "synthetic_method",
      status: "passed",
      testCaseCount: 1,
      comparisonReportPath: `.bioproblem/paper-agents/${agentId}/comparison.json`,
      comparisonReportSha256: comparisonSha,
    }],
    independentVerification: {
      status: "passed",
      verificationMode: "source_and_artifact_review",
      reportPath: `.bioproblem/paper-agents/${agentId}/independent.json`,
      reportSha256: independentSha,
    },
  };
  const validationSha = writeJson(resolve(agentDirectory, "validation-report.json"), validation);
  const manifestSha = writeJson(resolve(agentDirectory, "manifest.json"), {
    paperAgentId: agentId,
    paperId: "synthetic-method-paper",
    title: "Synthetic method input logging fixture",
    version: "1",
    executableMethod: {
      dockerImageDigest: validation.dockerImageDigest,
      sourceRevision: "testref",
      toolNames: ["synthetic_method"],
      validationReportSha256: validationSha,
    },
  });

  const statePath = resolve(workspace, "problem.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.paperAgents.push({
    paperAgentId: agentId,
    paperId: "synthetic-method-paper",
    title: "Synthetic method input logging fixture",
    manifestSha256: manifestSha,
    executableMethodStatus: "validated",
  });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");

  const ctx = {
    model: { api: "openai-completions", provider: "synthetic-test", id: "fixture-model" },
    modelRegistry: { getApiKeyForProvider: async () => "fixture-key" },
  };
  const response = await call("bioproblem_run_paper_method", {
    problemId,
    paperAgentId: agentId,
    toolName: "synthetic_method",
    claimIds: [claimId],
    argumentsJson: JSON.stringify({ input: "missing-public-data.h5ad" }),
    inputFiles: ["missing-public-data.h5ad"],
  }, ctx);
  const result = JSON.parse(response.content[0].text);
  assert.equal(result.status, "failed");
  assert.match(result.error, /missing-public-data\.h5ad/i);

  const persisted = JSON.parse(readFileSync(statePath, "utf8"));
  const run = persisted.toolRuns.find((item) => item.toolRunId === result.toolRunId);
  assert.ok(run, "failed method attempt should persist a ToolRun");
  assert.equal(run.status, "failed");
  assert.deepEqual(run.claimIds, [claimId]);
  assert.deepEqual(run.query.inputFilesRequested, ["missing-public-data.h5ad"]);

  // Seed a clearly synthetic completed run, then exercise the real tool without
  // permitting credential access, Docker or any scientific execution.
  const publicFile = resolve(workspace, 'inputs/public.csv'); writeFileSync(publicFile, 'fixture\n');
  const digest = text => createHash('sha256').update(text).digest('hex');
  const originalId = `run_${randomUUID().replaceAll('-', '')}`;
  const outputDirectory = resolve(workspace, 'method-runs', originalId); mkdirSync(outputDirectory, { recursive: true });
  const output = 'synthetic result\n'; writeFileSync(resolve(outputDirectory, 'result.csv'), output);
  const original = { ...structuredClone(run), toolRunId: originalId, status: 'completed', finishedAt: 'synthetic-original-time',
    query: { ...run.query, arguments: { input: 'public.csv' }, inputFilesRequested: ['public.csv'],
      inputFiles: [{ path: 'public.csv', sizeBytes: 8, sha256: digest('fixture\n'), containerPath: '/bioproblem/inputs/input-01.csv' }] },
    outputArtifacts: [{ path: `.bioproblem/workspaces/${problemId}/method-runs/${originalId}/result.csv`, sizeBytes: Buffer.byteLength(output), sha256: digest(output) }] };
  delete original.error; persisted.toolRuns.push(original); writeJson(statePath, persisted);
  const noExecution = { model: ctx.model, modelRegistry: { getApiKeyForProvider: async () => { throw new Error('Credential access would start a fresh run'); } } };
  const newClaim = JSON.parse((await call('bioproblem_create_claim', { problemId, text: 'Synthetic follow-up Claim' })).content[0].text).claimId;
  const same = { problemId, paperAgentId: agentId, toolName: 'synthetic_method', claimIds: [newClaim],
    argumentsJson: '{"input":"public.csv"}', inputFiles: ['public.csv'] };
  const reuse = JSON.parse((await call('bioproblem_run_paper_method', same, noExecution)).content[0].text);
  assert.equal(reuse.toolRunId, originalId); assert.equal(reuse.execution, 'reused'); assert.equal(reuse.newScientificExecution, false);
  const after = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(after.toolRuns.length, 2); const saved = after.toolRuns.find(r => r.toolRunId === originalId);
  assert.ok(saved.claimIds.includes(newClaim)); assert.equal(saved.finishedAt, original.finishedAt);
  assert.equal(saved.reuseAssociations.length, 1);
  await assert.rejects(call('bioproblem_run_paper_method', { ...same, forceNew: true }, noExecution), /fresh run/);
  writeFileSync(resolve(outputDirectory, 'result.csv'), 'tampered result\n');
  await assert.rejects(call('bioproblem_run_paper_method', same, noExecution), /fresh run/);
  writeFileSync(resolve(outputDirectory, 'result.csv'), output); writeFileSync(publicFile, 'changed\n');
  await assert.rejects(call('bioproblem_run_paper_method', same, noExecution), /fresh run/);
});
