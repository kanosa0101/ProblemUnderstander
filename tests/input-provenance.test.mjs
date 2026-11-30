import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tools = new Map();
const handlers = new Map();
const sessionEntries = [];

bioproblemExtension({
  registerTool: (tool) => tools.set(tool.name, tool),
  on: (event, handler) => handlers.set(event, handler),
  appendEntry: (customType, data) => sessionEntries.push({ customType, data }),
});

function readState(problemId) {
  return JSON.parse(readFileSync(resolve(projectRoot, ".bioproblem", "workspaces", problemId, "problem.json"), "utf8"));
}

function removeProblem(problemId) {
  if (/^bp_[a-f0-9]{32}$/.test(problemId)) {
    rmSync(resolve(projectRoot, ".bioproblem", "workspaces", problemId), { recursive: true, force: true });
  }
}

async function createProblemFromInput(source) {
  handlers.get("input")({ text: "User supplied scientific context", source });
  handlers.get("before_agent_start")({});
  const created = await tools.get("bioproblem_create").execute("test", {
    question: "Input origin test",
    entities: [],
    contextFacts: [{ key: "cell_model", value: "human macrophage", source: "user" }],
  });
  return created.details.problemId;
}

test("binds user context to an RPC input and persists a hash-only session audit entry", async () => {
  const problemId = await createProblemFromInput("rpc");
  try {
    const fact = readState(problemId).contextFacts[0];
    assert.equal(fact.source, "user");
    assert.equal(fact.inputOrigin.inputSource, "rpc");
    assert.match(fact.inputOrigin.inputEventId, /^inp_[a-f0-9]{32}$/);
    assert.match(fact.inputOrigin.textSha256, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(fact.inputOrigin).includes("User supplied scientific context"), false);
    assert.equal(sessionEntries.at(-1).customType, "bioproblem_input_origin");
    assert.equal(sessionEntries.at(-1).data.inputEventId, fact.inputOrigin.inputEventId);
  } finally {
    removeProblem(problemId);
  }
});

test("preserves an explicitly declared synthetic test input as a non-human fact source", async () => {
  for (const marker of ["[合成测试，不代表真人验收]", "[合成交互测试]", "[合成闭环测试，非真人验收]", "合成科研协作测试，非真实实验", "合成软件测试，非真实实验记录或真人验收", "合成端到端流程测试", "合成科研工作流测试："]) {
    handlers.get("input")({ text: `${marker} human macrophage context`, source: "interactive" });
    handlers.get("before_agent_start")({});
    const created = await tools.get("bioproblem_create").execute("test", {
      question: "Synthetic input origin test",
      entities: [],
      contextFacts: [{ key: "cell_model", value: "human macrophage", source: "user" }],
    });
    try {
      const fact = readState(created.details.problemId).contextFacts[0];
      assert.equal(fact.source, "synthetic_test");
      assert.equal(fact.inputOrigin.inputSource, "interactive");
      assert.equal(fact.inputOrigin.declaredSyntheticTest, true);
      assert.equal(sessionEntries.at(-1).data.declaredSyntheticTest, true);
      assert.equal(JSON.stringify(fact.inputOrigin).includes("human macrophage context"), false);
    } finally {
      removeProblem(created.details.problemId);
    }
  }
});

test("marks an unmodified QA prompt synthetic when the Pi process has an explicit test-run ID", async () => {
  const priorRunId = process.env.BIOPROBLEM_SYNTHETIC_TEST_RUN_ID;
  process.env.BIOPROBLEM_SYNTHETIC_TEST_RUN_ID = "pbmc-q01-retest-20261017";
  const runtimeTools = new Map();
  const runtimeHandlers = new Map();
  const runtimeEntries = [];
  try {
    bioproblemExtension({
      registerTool: (tool) => runtimeTools.set(tool.name, tool),
      on: (event, handler) => runtimeHandlers.set(event, handler),
      appendEntry: (customType, data) => runtimeEntries.push({ customType, data }),
    });
  } finally {
    if (priorRunId === undefined) delete process.env.BIOPROBLEM_SYNTHETIC_TEST_RUN_ID;
    else process.env.BIOPROBLEM_SYNTHETIC_TEST_RUN_ID = priorRunId;
  }

  runtimeHandlers.get("input")({
    text: "我准备把公开数据集 pbmc_1k_v3 当作多供者样本，用它比较供者间的 LST1。",
    source: "interactive",
  });
  runtimeHandlers.get("before_agent_start")({});
  const created = await runtimeTools.get("bioproblem_create").execute("test", {
    question: "Synthetic test-run provenance",
    entities: [],
    contextFacts: [{ key: "dataset", value: "pbmc_1k_v3", source: "user" }],
  });
  try {
    const fact = readState(created.details.problemId).contextFacts[0];
    assert.equal(fact.source, "synthetic_test");
    assert.equal(fact.inputOrigin.inputSource, "interactive");
    assert.equal(fact.inputOrigin.declaredSyntheticTest, true);
    assert.equal(fact.inputOrigin.syntheticTestRunId, "pbmc-q01-retest-20261017");
    assert.equal(runtimeEntries.at(-1).data.syntheticTestRunId, "pbmc-q01-retest-20261017");
  } finally {
    removeProblem(created.details.problemId);
  }
});

test("does not classify extension-generated input as a user-originated fact", async () => {
  const problemId = await createProblemFromInput("extension");
  try {
    const fact = readState(problemId).contextFacts[0];
    assert.equal(fact.source, "system_orchestration");
    assert.equal(fact.inputOrigin.inputSource, "extension");
  } finally {
    removeProblem(problemId);
  }
});

test("marks a user-source fact unknown when no Pi input event was captured", async () => {
  handlers.get("before_agent_start")({});
  const created = await tools.get("bioproblem_create").execute("test", {
    question: "Missing input origin test",
    entities: [],
    contextFacts: [{ key: "cell_model", value: "human macrophage", source: "user" }],
  });
  try {
    const fact = readState(created.details.problemId).contextFacts[0];
    assert.equal(fact.source, "source_unknown");
    assert.equal(fact.inputOrigin, undefined);
  } finally {
    removeProblem(created.details.problemId);
  }
});

test("does not share pending input provenance between extension instances", async () => {
  handlers.get("input")({ text: "A different session message", source: "extension" });
  const isolatedTools = new Map();
  const isolatedHandlers = new Map();
  bioproblemExtension({
    registerTool: (tool) => isolatedTools.set(tool.name, tool),
    on: (event, handler) => isolatedHandlers.set(event, handler),
    appendEntry: () => {},
  });
  isolatedHandlers.get("before_agent_start")({});
  const created = await isolatedTools.get("bioproblem_create").execute("test", {
    question: "Isolated input origin test",
    entities: [],
    contextFacts: [{ key: "cell_model", value: "human macrophage", source: "user" }],
  });
  try {
    assert.equal(readState(created.details.problemId).contextFacts[0].source, "source_unknown");
  } finally {
    removeProblem(created.details.problemId);
  }
});

test("marks facts unknown when an input was queued into an already running turn", async () => {
  handlers.get("input")({ text: "Current question", source: "rpc" });
  handlers.get("before_agent_start")({});
  handlers.get("input")({ text: "Queued follow-up", source: "rpc", streamingBehavior: "followUp" });
  const created = await tools.get("bioproblem_create").execute("test", {
    question: "Queued input origin test",
    entities: [],
    contextFacts: [{ key: "cell_model", value: "human macrophage", source: "user" }],
  });
  try {
    const fact = readState(created.details.problemId).contextFacts[0];
    assert.equal(fact.source, "source_unknown");
    assert.equal(fact.inputOrigin, undefined);
  } finally {
    removeProblem(created.details.problemId);
  }
});
