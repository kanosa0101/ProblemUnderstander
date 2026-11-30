import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("the workflow skill stays within Pi's 8 KiB load limit", () => {
  const skill = readFileSync(new URL("../.pi/skills/problem-understander-workflow/SKILL.md", import.meta.url));
  assert.ok(skill.byteLength <= 8192, `workflow skill is ${skill.byteLength} bytes`);
});

test("the workflow gives one bounded fallback after an official-source 429", () => {
  const entrypoint = readFileSync(new URL("../.pi/skills/problem-understander-workflow/SKILL.md", import.meta.url), "utf8");
  assert.match(entrypoint, /read `WORKFLOW_REFERENCE\.md`/i);
  const skill = entrypoint + "\n" + readFileSync(new URL("../.pi/skills/problem-understander-workflow/WORKFLOW_REFERENCE.md", import.meta.url), "utf8");
  assert.match(skill, /On HTTP 403\/429, stop requesting that source;.*At most one direct official data-file URL already returned.*otherwise preserve the field as unknown/i);
  assert.match(skill, /do not retry via URL variants, headers, mirrors, proxies, caches, headless browsers or opaque scripts/i);
  assert.match(skill, /Do not download full matrices or analysis bundles for metadata-only questions/i);
});

test("blocks retries and proxy routes after a source returns HTTP 429", async () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  const sourceUrl = "https://www.10xgenomics.com/datasets/pbmc_1k_v3";
  await handlers.get("tool_result")({ toolName: "bash", input: { command: `curl -sS \"${sourceUrl}\"` },
    content: [{ type: "text", text: "429 34217" }], isError: false });

  const gate = handlers.get("tool_call");
  const retry = gate({ toolName: "bash", input: { command: `curl -A Mozilla \"${sourceUrl}\"` } });
  assert.equal(retry?.block, true);
  assert.match(retry?.reason ?? "", /HTTP 403\/429.*Do not retry/i);

  const proxy = gate({ toolName: "bash", input: { command: `curl \"https://r.jina.ai/${sourceUrl}\"` } });
  assert.equal(proxy?.block, true);
  assert.equal(gate({ toolName: "bio_database_query", input: { term: "pbmc_1k_v3" } }), undefined);
});

test("a new researcher turn clears prior rate-limit blocks", async () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  const sourceUrl = "https://www.10xgenomics.com/datasets/pbmc_1k_v3";
  await handlers.get("tool_result")({ toolName: "bash", input: { command: `curl \"${sourceUrl}\"` },
    content: [{ type: "text", text: "HTTP 429" }], isError: false });
  const gate = handlers.get("tool_call");
  assert.equal(gate({ toolName: "bash", input: { command: `curl \"${sourceUrl}\"` } })?.block, true);
  handlers.get("input")({ text: "Continue the local report formatting.", source: "interactive" });
  const retry = gate({ toolName: "bash", input: { command: `curl \"${sourceUrl}\"` } });
  assert.equal(retry, undefined);
});

test("method construction has a bounded entrypoint and an explicit detailed protocol", () => {
  const skill = readFileSync(new URL('../.pi/skills/paper-method-preparation/SKILL.md', import.meta.url), 'utf8');
  assert.ok(Buffer.byteLength(skill) <= 8192);
  assert.match(skill, /METHOD_REFERENCE\.md/);
});

test("the current workflow contract is attached to each Pi system prompt without inventing user input", () => {
  const handlers = new Map();
  const entries = [];
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler),
    appendEntry: (...entry) => entries.push(entry) });
  const result = handlers.get("before_agent_start")({ systemPrompt: "Original Pi system prompt" });
  assert.ok(result?.systemPrompt?.startsWith("Original Pi system prompt\n"));
  assert.match(result.systemPrompt, /bioproblem_prepare_reply/);
  assert.match(result.systemPrompt, /For a new biological question.*bioproblem_create.*before shell, database, paper, resource, or subagent tools/);
  assert.match(result.systemPrompt, /Evidence IDs and ToolRun IDs.*belong to the exact Claim/i);
  assert.match(result.systemPrompt, /omit executableMethod when no validated method branch exists/i);
  assert.match(result.systemPrompt, /After any HTTP 403\/429, stop that source for this turn.*proxy\/cache\/archive\/mirror routes/);
  assert.match(result.systemPrompt, /when source investigation is needed.*prepare\/build/i);
  assert.match(result.systemPrompt, /answer that request directly/i);
  assert.match(result.systemPrompt, /unavailable figure.*cannot.*absence/i);
  assert.match(result.systemPrompt, /knockdown.*knockout.*inconsisten/i);
  assert.match(result.systemPrompt, /inspect.*local.*manifest/i);
  assert.match(result.systemPrompt, /gene-list annotation.*cannot substitute.*expression-matrix/i);
  assert.match(result.systemPrompt, /single downstream marker such as NQO1.*compatible with pathway engagement.*does not establish NFE2L2-specific activation/i);
  assert.match(result.systemPrompt, /no change in IL-6 means no drug-associated effect was observed at that readout/i);
  assert.match(result.systemPrompt, /unvalidated knockdown cannot establish either dependence or independence/i);
  assert.match(result.systemPrompt, /persistent phenotype may reflect inadequate target reduction.*disappearing phenotype may reflect off-target or toxicity effects/i);
  assert.match(result.systemPrompt, /discovery snippet is only a retrieval lead.*never paper Evidence or a source-backed design rule.*preparation and a Claim\/context-scoped Paper Agent query/i);
  assert.match(result.systemPrompt, /never bulk-set reviewed flags or reuse review notes from another paper/i);
  assert.match(result.systemPrompt, /must use source_indexed/);
  assert.match(result.systemPrompt, /bioproblem_read_paper_source.*exact table filters\/counts/);
  assert.match(result.systemPrompt, /Structural verification is not whole-paper semantic review/);
  assert.match(result.systemPrompt, /legacy_review_declared/);
  assert.match(result.systemPrompt, /Before construction.*bioproblem_list_paper_agents.*bioproblem_register_paper_agent/);
  assert.match(result.systemPrompt, /new problem does not require rebuilding.*project-level build.*bioproblem_publish_paper_agent/);
  assert.match(result.systemPrompt, /data-analysis request.*paper method.*build/i);
  assert.match(result.systemPrompt, /do not replace.*unregistered.*host.*script/i);
  assert.equal(result.message, undefined);
  assert.equal(entries.length, 0);
  const repeated = handlers.get("before_agent_start")({ systemPrompt: result.systemPrompt });
  assert.equal(repeated, undefined);
});

test("ProblemUnderstander blocks the UI approval plan board while preserving research tools", () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  const gate = handlers.get("tool_call");
  assert.equal(typeof gate, "function");
  assert.equal(gate({ toolName: "plan_update", input: {} }).block, true);
  assert.equal(gate({ toolName: "bioproblem_run_paper_method", input: {} }), undefined);
  assert.equal(gate({ toolName: "bash", input: { command: "python --version" } }), undefined);
});

test("blocks external research tools until a new biological question has a persisted Problem", async () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  handlers.get("input")({ text: "请核查 PBMC 数据集中 LST1 的供者与细胞数。", source: "interactive" });
  handlers.get("before_agent_start")({ systemPrompt: "Pi" });
  const gate = handlers.get("tool_call");
  const blocked = gate({ toolName: "bash", input: { command: "curl https://example.org" } });
  assert.equal(blocked?.block, true);
  assert.match(blocked?.reason ?? "", /bioproblem_create.*before.*external|create.*Problem.*before.*shell/i);
  assert.equal(gate({ toolName: "read", input: { path: "notes.md" } }), undefined);

  await handlers.get("tool_result")({ toolName: "bioproblem_create", isError: false, input: {}, details: { problemId: "bp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } });
  assert.equal(gate({ toolName: "bash", input: { command: "curl https://example.org" } }), undefined);
});

test("does not gate shell use for a non-biological coding request", () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  handlers.get("input")({ text: "Check the package version and build script.", source: "interactive" });
  handlers.get("before_agent_start")({ systemPrompt: "Pi" });
  assert.equal(handlers.get("tool_call")({ toolName: "bash", input: { command: "npm --version" } }), undefined);
});

test("restores a persisted Problem so follow-up biological work is not blocked", () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  handlers.get("session_start")({}, { sessionManager: { getBranch: () => [{ type: "custom",
    customType: "bioproblem_problem_created", data: { problemId: "bp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } }] } });
  handlers.get("input")({ text: "继续查询该基因的实验背景。", source: "interactive" });
  assert.equal(handlers.get("tool_call")({ toolName: "bash", input: { command: "curl https://example.org" } }), undefined);
});

test("follow-up turns receive the active Problem ID and block accidental second Problems", async () => {
  const handlers = new Map();
  const entries = [];
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: (...entry) => entries.push(entry) });
  const problemId = "bp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  await handlers.get("tool_result")({ toolName: "bioproblem_create", isError: false, input: {}, details: { problemId } });
  handlers.get("input")({ text: "对于 Jonsson 等人的冰岛队列，OR 是多少？", source: "interactive" });
  const first = handlers.get("before_agent_start")({ systemPrompt: "Pi" });
  assert.match(first.systemPrompt, new RegExp(`Active research problem ID: ${problemId}`));
  const repeated = handlers.get("before_agent_start")({ systemPrompt: first.systemPrompt });
  assert.equal(repeated, undefined);
  const blocked = handlers.get("tool_call")({ toolName: "bioproblem_create", input: { question: "Same study, narrower follow-up" } });
  assert.equal(blocked?.block, true);
  assert.match(blocked?.reason ?? "", /continue.*active Problem|reuse.*Problem/i);
  handlers.get("input")({ text: "请新建一个独立研究问题 Agent。", source: "interactive" });
  assert.equal(handlers.get("tool_call")({ toolName: "bioproblem_create", input: { question: "Separate research question" } }), undefined);
});

test("allows a new conversation to resume an explicitly supplied persisted Problem ID", async () => {
  const handlers = new Map();
  const tools = new Map();
  bioproblemExtension({ registerTool: (tool) => tools.set(tool.name, tool), on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  const created = await tools.get("bioproblem_create").execute("test", { question: "Explicit resume gate test", entities: [], contextFacts: [] });
  const problemId = created.details.problemId;
  try {
    handlers.get("input")({ text: `请继续问题 ${problemId}，查询 LST1 基因背景。`, source: "interactive" });
    assert.equal(handlers.get("tool_call")({ toolName: "bash", input: { command: "curl https://example.org" } }), undefined);
  } finally {
    rmSync(resolve(projectRoot, ".bioproblem", "workspaces", problemId), { recursive: true, force: true });
  }
});
