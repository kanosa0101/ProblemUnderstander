import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { discoverAgents } from '../node_modules/pi-subagents/src/agents/agents.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflowSkill = readFileSync(resolve(projectRoot, ".pi", "skills", "problem-understander-workflow", "SKILL.md"), "utf8");
const workflowReference = readFileSync(resolve(projectRoot, ".pi", "skills", "problem-understander-workflow", "WORKFLOW_REFERENCE.md"), "utf8");
const methodSkill = readFileSync(resolve(projectRoot, ".pi", "skills", "paper-method-preparation", "SKILL.md"), "utf8");
const methodReference = readFileSync(resolve(projectRoot, ".pi", "skills", "paper-method-preparation", "METHOD_REFERENCE.md"), "utf8");
const paperPreparationSkill = readFileSync(resolve(projectRoot, ".pi", "skills", "paper-resource-preparation", "SKILL.md"), "utf8");
const builderAgent = readFileSync(resolve(projectRoot, ".pi", "agents", "paper-agent-builder.md"), "utf8");

test("project subagents use the active CLI and preserve conditional Web UI compatibility", () => {
  assert.match(workflowSkill, /read `WORKFLOW_REFERENCE\.md`/i);
  assert.match(methodSkill, /read \[METHOD_REFERENCE\.md\]\(METHOD_REFERENCE\.md\)/);
  assert.match(workflowReference, /CLI agent\/task\/async schema/);
  assert.match(builderAgent, /subagent\(\{agent: "paper-agent", task:/);
  assert.match(builderAgent, /Web UI spawn\/persist\/get_result applies only where exposed/);
  assert.match(workflowReference, /action: "spawn"/);
  assert.match(workflowReference, /global UI template/);
  assert.doesNotMatch(`${methodSkill}\n${methodReference}`, /subagent\(\{\s*agent:\s*"paper-agent"/);
});

test('method opportunity decisions require inspected entrypoints, not package or study-result shortcuts',()=>{
 assert.match(methodSkill,/Methods, code\/data availability statements and the relevant supplementary inventory/);
 assert.match(methodSkill,/focused search by the exact paper identity for author-linked code/);
 assert.match(methodSkill,/checkedSources/);assert.match(methodSkill,/assessmentStatus/);
 assert.match(methodSkill,/Small sample size or exploratory findings limit scientific conclusions, not algorithm reusability/);
 assert.match(methodSkill,/A missing original cohort does not prevent constructing an implementation with a suitable public example/);
 assert.match(builderAgent,/partial assessment and `defer`, not `unavailable`/);
 assert.match(workflowReference,/workspaces\/<problemId>\/artifacts/);
});

test('paper-query role avoids conflicting generic attestation while preserving domain validation',()=>{
 const role=readFileSync(resolve(projectRoot,'.pi/agents/paper-agent.md'),'utf8');
 const policy=JSON.parse(role.match(/^acceptance: (.+)$/m)[1]);assert.equal(policy.level,'none');assert.ok(policy.reason);
 assert.match(role,/exactly one raw JSON object/);
 assert.match(role,/Save any unresolved source conflict in the affected Evidence's `limitations`/);
 assert.match(workflowReference,/method builders\/verifiers retain their existing independent execution and acceptance gates/);
 const discovered=discoverAgents(projectRoot,'project',undefined,{globalNpmRoot:null});
 const agent=discovered.agents.find(a=>a.name==='paper-agent');
 assert.equal(agent.defaultAcceptance.level,'none');assert.equal(agent.defaultAcceptance.reason,policy.reason);
});

test("normal ProblemUnderstander workflow avoids the approval-gated plan board", () => {
  assert.match(workflowReference, /do not use the UI's approval-gated `plan_update` board/i);
  assert.match(workflowReference, /Do not send or invent `role=user` turns to trigger workflow steps, add corrections, or simulate a follow-up/i);
  assert.match(workflowReference, /Do not inject subagent work, corrections, or workflow steps into the parent as `role=user` messages/i);
});

test("new Pi conversations do not auto-resume old problems by text similarity", () => {
  assert.match(workflowSkill, /For a new study, create one research problem from the question and its supplied background.*Resume another saved problem only when the researcher identifies it/i);
  assert.match(workflowReference, /For a new task, call `bioproblem_create`/);
  assert.match(workflowReference, /For a continuing task, use `bioproblem_read` with its `problem_id`/);
  assert.match(workflowReference, /Do not scan old workspaces or match by similar question text/i);
});

test("workflow documentation distinguishes both knockdown outcomes and unprepared search leads", () => {
  const workflow = `${workflowSkill}\n${workflowReference}`;
  assert.match(workflow, /persistent phenotype may reflect inadequate target reduction.*disappearing phenotype may reflect off-target or toxicity effects/i);
  assert.match(workflow, /discovery snippet is only a retrieval lead.*never paper Evidence or a source-backed design rule.*preparation and a Claim\/context-scoped Paper Agent query/i);
});

test("paper review instructions forbid fabricated bulk page-review attestations", () => {
  assert.match(paperPreparationSkill, /Never bulk-set `reviewed` flags.*copy page\/source review notes from another paper/i);
  assert.match(paperPreparationSkill, /checks do not.*prove that every page was inspected.*certify scientific interpretation/i);
  assert.match(paperPreparationSkill, /Layout defects, missing supplements and unavailable figures remain explicit limitations/i);
  assert.match(paperPreparationSkill, /New or changed resource registrations require `source_indexed`/);
  assert.match(paperPreparationSkill, /resolves reading locations against their bound originals/);
});

test("paper reading bounds retrieval and checks exact numeric/source fields before reply", () => {
  const role = readFileSync(resolve(projectRoot, ".pi/agents/paper-agent.md"), "utf8");
  assert.match(role, /final message must be exactly one raw JSON object/i);
  assert.match(role, /no prose, headings, or markdown fences/i);
  assert.match(role, /bioproblem_read_paper_source/);
  assert.match(role, /use returned matched-row counts and countBy groups instead of counting printed rows/i);
  assert.match(role, /coordinate and its genome assembly are one source-bound observation/i);
  assert.match(role, /never merge parameters from neighboring Methods into a range/i);
  assert.match(role, /Check both `evidenceText` and `experimentContext`/);
  assert.match(workflowReference, /complete an incremental query for that Claim before preparing a reply/i);
  assert.match(paperPreparationSkill, /Do not manually rename or renumber a table/);
});
