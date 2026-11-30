import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tools = new Map();
const handlers = new Map();
bioproblemExtension({
  registerTool: (tool) => tools.set(tool.name, tool),
  on: (event, handler) => handlers.set(event, handler),
  appendEntry: () => {},
});

function readState(problemId) {
  const path = resolve(projectRoot, ".bioproblem", "workspaces", problemId, "problem.json");
  return JSON.parse(readFileSync(path, "utf8"));
}

function removeProblem(problemId) {
  if (/^bp_[a-f0-9]{32}$/.test(problemId)) {
    rmSync(resolve(projectRoot, ".bioproblem", "workspaces", problemId), { recursive: true, force: true });
  }
}

async function createProblem(contextFacts) {
  if (contextFacts.some((fact) => fact.source === "user")) {
    handlers.get("input")({ text: "Context update test input", source: "rpc" });
    handlers.get("before_agent_start")({});
  }
  const created = await tools.get("bioproblem_create").execute("test", {
    question: "Context update test",
    entities: [],
    contextFacts,
  });
  return created.details.problemId;
}

test("same-source context correction replaces the current fact and preserves its history", async () => {
  const problemId = await createProblem([
    { key: "treatment_duration", value: "unknown", source: "user" },
  ]);

  try {
    handlers.get("input")({ text: "The human corrects the context", source: "rpc" });
    handlers.get("before_agent_start")({});
    await tools.get("bioproblem_update_context").execute("test", {
      problemId,
      facts: [{ key: "treatment_duration", value: "24 hours", source: "user" }],
    });

    const state = readState(problemId);
    assert.equal(state.contextVersion, 2);
    assert.deepEqual(state.contextFacts.map(({ key, value, source }) => ({ key, value, source })), [
      { key: "treatment_duration", value: "24 hours", source: "user" },
    ]);
    assert.deepEqual(state.contextHistory.map((entry) => entry.facts[0].value), ["unknown", "24 hours"]);
  } finally {
    removeProblem(problemId);
  }
});

test("context values from different sources remain available as separate facts", async () => {
  const problemId = await createProblem([
    { key: "organism", value: "Homo sapiens", source: "user" },
  ]);

  try {
    await tools.get("bioproblem_update_context").execute("test", {
      problemId,
      facts: [{ key: "organism", value: "Mus musculus", source: "file" }],
    });

    const facts = readState(problemId).contextFacts;
    assert.deepEqual(facts.map(({ key, value, source }) => ({ key, value, source })), [
      { key: "organism", value: "Homo sapiens", source: "user" },
      { key: "organism", value: "Mus musculus", source: "file" },
    ]);
  } finally {
    removeProblem(problemId);
  }
});
