import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from 'node:os';
import { resolve } from "node:path";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";
import { recordFixtureReviews, recordFixtureMethodAssessments } from './helpers/reviewed-reply.mjs';

const root = resolve(import.meta.dirname, "..");
const tools = new Map();
const handlers = new Map();
const entries=[];
bioproblemExtension({ registerTool: (tool) => tools.set(tool.name, tool), on: (name, handler) => handlers.set(name, handler), appendEntry: (customType,data) => entries.push({type:'custom',customType,data}) });
const call = async (name, args) => {
  assert.ok(tools.has(name), `Missing tool: ${name}`);
  return JSON.parse((await tools.get(name).execute("reply-test", name === 'bioproblem_prepare_reply' ? { detail: 'full', ...args } : args)).content[0].text);
};
const paperQueryResult = (paperId, claimIds, evidenceStatus = "evidence_found") => JSON.stringify({ paper_id: paperId, claim_ids: claimIds,
  evidence_status: evidenceStatus, recorded_evidence_ids: [],
  claim_results: claimIds.map(claim_id => ({ claim_id, evidence_status: evidenceStatus, stance: "unclear", evidence: [], reason: "Synthetic test result" })) });
async function fixture(t, register = true, sourceUrl, identifiers, assess = true) {
  const { problemId } = await call("bioproblem_create", { question: "Synthetic reply binding fixture" });
  t.after(() => rmSync(resolve(root, ".bioproblem/workspaces", problemId), { recursive: true, force: true }));
  const { claimId } = await call("bioproblem_create_claim", { problemId, text: "Synthetic condition-specific Claim" });
  const suffix = randomUUID().replaceAll("-", "");
  const paperAgentId = `pa_reply_${suffix}`;
  const sourceId = `package:reply-fixture-${suffix}`;
  const resourceDir = resolve(root, ".bioproblem/papers", `reply-${suffix}`);
  const agentDir = resolve(root, ".bioproblem/paper-agents", paperAgentId);
  let buildTaskId;
  if (register) {
    const task = await call("bioproblem_create_paper_agent_build_task", { problemId, paperAgentId,
      paperId: sourceId, title: "Synthetic reply resource", paperReference: sourceId,
      claimIds: [claimId], capabilities: ["paper_resources"] });
    buildTaskId = task.taskId;
    t.after(() => rmSync(resolve(root, ".bioproblem/paper-agent-builds", buildTaskId), { recursive: true, force: true }));
  }
  for (const dir of [resourceDir, agentDir]) {
    mkdirSync(dir, { recursive: true });
    t.after(() => { assert.ok(dir.startsWith(resolve(root, ".bioproblem"))); rmSync(dir, { recursive: true, force: true }); });
  }
  const resource = "# Synthetic reply resource\n";
  writeFileSync(resolve(resourceDir, "SKILL.md"), resource);
  writeFileSync(resolve(resourceDir, "source.txt"), resource);
  const digest = value => createHash('sha256').update(value).digest('hex');
  const prefix = `.bioproblem/papers/reply-${suffix}`;
  const index = JSON.stringify({ schemaVersion: 1, format: 'bioproblem-source-index', paperId: sourceId,
    status: 'source_indexed', semanticReview: 'not_performed', mainSourceId: 'synthetic-source',
    sources: [{ sourceId: 'synthetic-source', path: `${prefix}/source.txt`, sha256: digest(resource), kind: 'text', sourceUrl }],
    artifacts: [{ path: `${prefix}/SKILL.md`, sha256: digest(resource) }],
    passages: [{ sourceId: 'synthetic-source', locator: { type: 'text_lines', value: 'lines 1-1', startLine: 1, endLine: 1 },
      path: `${prefix}/SKILL.md`, startLine: 1, endLine: 1, textSha256: digest(resource.trimEnd()) }] });
  writeFileSync(resolve(resourceDir, 'source-index.json'), index);
  if (buildTaskId) {
    for (const stage of ["source_discovery", "paper_resource_preparation", "paper_resource_review"]) {
      await call("bioproblem_update_paper_agent_build_stage", { problemId, taskId: buildTaskId,
        stage, status: "passed", summary: "Synthetic fixture artifact exists.",
        artifactPaths: [`.bioproblem/papers/reply-${suffix}/SKILL.md`] });
    }
  }
  writeFileSync(resolve(agentDir, "manifest.json"), JSON.stringify({ paperAgentId, paperId: sourceId,
    title: "Synthetic reply resource", version: "1.0.0", ...(identifiers ? { identifiers } : {}), evidenceResource: {
      path: `${prefix}/source-index.json`, status: "source_indexed", sha256: digest(index) } }));
  if (register) await call("bioproblem_register_paper_agent", { problemId, paperAgentId });
  if (register && assess) await recordFixtureMethodAssessments(call, problemId, 1);
  const query = async (claimIds = [claimId], output = paperQueryResult(sourceId, claimIds), terminalDetails = {}) => {
    const runId = `sa-${randomUUID().replaceAll("-", "")}`;
    await handlers.get("tool_result")?.({ toolName: "subagent", isError: false, input: { action: "spawn", type: "paper-agent",
      prompt: `MODE: query\nProblem: ${problemId}\nPackage: .bioproblem/papers/reply-${suffix}\nClaims: ${claimIds.join(",")}` },
      details: { convId: runId }, content: [] });
    await handlers.get("tool_result")?.({ toolName: "subagent", isError: false, input: { action: "get_result", runId },
      details: { convId: runId, streaming: false, state: "done", output, ...terminalDetails }, content: [] });
    return runId;
  };
  if (register) await query();
  const { evidence } = await call("bioproblem_record_evidence", {
    problemId, claimId, claimText: "Synthetic condition-specific Claim", evidenceText: "Synthetic located result",
    sourceType: "paper", sourceId: sourceUrl ?? sourceId, locator: "Methods 2.4; Figure 1a",
    proposedStance: "partly_supports", paperAgentStatus: "evidence_found",
  });
  return { problemId, claimId, sourceId, paperAgentId, resourceDir, buildTaskId, query, evidenceId: evidence.evidenceId };
}
const check = async (f, entry, version = 1) => {
  const input = {
  problemId: f.problemId, contextVersion: version,
  statements: [{ claimId: f.claimId, text: "Synthetic statement", evidenceIds: [f.evidenceId], use: "current_support", ...entry }],
  };
  // Deliberately invalid sources are still checked by prepare_reply's original gate.
  try { await recordFixtureReviews(call, input); } catch { /* The binding rejection is asserted by its test. */ }
  return call('bioproblem_prepare_reply', input);
};

test('native workflow completion registers both actual child queries once, without respawning', async t => {
  const f = await fixture(t);
  const base = mkdtempSync(resolve(tmpdir(), 'bioproblem-native-workflow-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const parentDir = resolve(base, 'workflow'), tree = resolve(base, 'parent');
  mkdirSync(parentDir); mkdirSync(tree);
  const parent = { runId: 'workflow', mode: 'workflow', cwd: root, sessionId: resolve(base, 'parent.jsonl'), steps: [] };
  for (const runId of ['child-one', 'child-two']) {
    const childDir = resolve(base, runId); mkdirSync(childDir);
    const sessionFile = resolve(tree, `${runId}.jsonl`);
    const prompt = `Task: BIOPROBLEM_INTERNAL_SUBTASK: paper-agent\nMODE: query\nProblem: ${f.problemId}\nPackage: ${f.resourceDir}\nClaim: ${f.claimId}`;
    writeFileSync(sessionFile, JSON.stringify({ type: 'message', message: { role: 'user', content: prompt } }) + '\n');
    const step = { agent: 'paper-agent', runId, parentWorkflowRunId: 'workflow', sessionFile };
    parent.steps.push(step);
    writeFileSync(resolve(childDir, 'status.json'), JSON.stringify({ runId, parentWorkflowRunId: 'workflow', mode: 'single',
      cwd: root, sessionId: parent.sessionId, state: 'complete', artifactsDir: childDir, processTerminal: { state: 'observed', runId },
      steps: [{ ...step, exitCode: 0, structuredOutput: JSON.parse(paperQueryResult(f.sourceId, [f.claimId])) }] }));
  }
  writeFileSync(resolve(parentDir, 'status.json'), JSON.stringify(parent));
  const event = { toolName: 'subagent', input: { workflow: 'synthetic.js', async: true },
    isError: false, content: [], details: { runId: 'workflow', asyncDir: parentDir } };
  await handlers.get('tool_result')(event);
  await handlers.get('tool_result')({ toolName: 'bg_wait', input: {}, content: [], details: {}, isError: false });
  let state = JSON.parse(readFileSync(resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json')));
  const queries = state.paperAgents.find(a => a.paperAgentId === f.paperAgentId).paperQueries.filter(q => q.runId.startsWith('child-'));
  assert.equal(queries.length, 2); assert.ok(queries.every(q => q.status === 'completed'));
  handlers.get('session_start')({}, { sessionManager: { getBranch: () => entries } });
  await handlers.get('tool_result')({ toolName: 'bg_wait', input: {}, content: [], details: {}, isError: false });
  state = JSON.parse(readFileSync(resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json')));
  assert.equal(state.paperAgents.find(a => a.paperAgentId === f.paperAgentId).paperQueries.filter(q => q.runId.startsWith('child-')).length, 2);
});

test("a registered source-index URL binds current paper evidence", async (t) => {
  const url = `https://example.org/reply-source-${randomUUID()}`;
  const f = await fixture(t, true, url);
  const out = await check(f);
  assert.match(out.renderedText, /example\.org\/reply-source-/);
});

test('saved source conflicts survive the prepared user-facing references',async t=>{
 const f=await fixture(t);const path=resolve(root,'.bioproblem/workspaces',f.problemId,'problem.json');
 const state=JSON.parse(readFileSync(path,'utf8'));
 const conflict='Methods 2.7 describes knockdown; Figure 2B labels knockout; their relationship is unresolved.';
 state.evidence.find(e=>e.evidenceId===f.evidenceId).limitations=[conflict,`Internal trace ${f.claimId}`];
 writeFileSync(path,JSON.stringify(state));
 const reply=await check(f,{use:'source_boundary'});
 assert.ok(reply.renderedText.includes(conflict));assert.match(reply.renderedText,/限制：/);
 assert.ok(!reply.renderedText.includes(f.claimId));
});

test('query record preserves rejected native acceptance rather than completed status',async t=>{
 const f=await fixture(t);const runId=await f.query([f.claimId],undefined,{acceptance:{status:'rejected'}});
 const state=JSON.parse(readFileSync(resolve(root,'.bioproblem/workspaces',f.problemId,'problem.json'),'utf8'));
 const query=state.paperAgents.find(a=>a.paperAgentId===f.paperAgentId).paperQueries.find(q=>q.runId===runId);
 assert.equal(query.status,'failed');assert.equal(query.acceptanceStatus,'rejected');
});

test('new problem cannot deliver a paper-backed final reply while method assessment is omitted',async t=>{
 const f=await fixture(t,true,undefined,undefined,false);
 const reply={problemId:f.problemId,contextVersion:1,statements:[{claimId:f.claimId,text:'Synthetic statement',use:'current_support',evidenceIds:[f.evidenceId]}]};
 await assert.rejects(call('bioproblem_prepare_reply',reply),/method preparation is unfinished.*record_method_assessment/);
 await recordFixtureMethodAssessments(call,f.problemId,1);
 assert.equal((await call('bioproblem_read',{problemId:f.problemId,view:'summary'})).summary.methodPreparation.status,'assessments_recorded');
 await recordFixtureReviews(call,reply);assert.ok((await call('bioproblem_prepare_reply',reply)).renderedText);
});

test('planned method cannot satisfy delivery until registered; an explicit deferred gap can',async t=>{
 const f=await fixture(t);const state=await call('bioproblem_read',{problemId:f.problemId,view:'full'});
 const assessment=state.methodAssessments.at(-1);const operation={name:'Synthetic candidate',decision:'build_now',toolName:'not_registered',sourceEntrypoint:'source.py:run',inputsAndExamples:'Public example',reason:'Relevant candidate',laterTrigger:'Complete validation'};
 const input={problemId:f.problemId,paperAgentId:f.paperAgentId,contextVersion:1,assessment:{assessmentStatus:'complete',checkedSources:assessment.checkedSources,operations:[operation],summary:'Synthetic method plan'}};
 await call('bioproblem_record_method_assessment',input);
 await assert.rejects(check(f),/pending tools: .*not_registered/);
 await call('bioproblem_record_method_assessment',{...input,assessment:{...input.assessment,assessmentStatus:'partial',operations:[{...operation,decision:'defer',reason:'Synthetic source access blocked',laterTrigger:'Restore source access'}]}});
 const result=await check(f);assert.ok(result.renderedText);
 assert.equal((await call('bioproblem_read',{problemId:f.problemId,view:'summary'})).summary.methodPreparation.status,'recorded_with_gaps');
 await assert.rejects(call('bioproblem_record_method_assessment',{...input,contextVersion:2}),/current context/);
});

test('native resume inherits the invalid original query scope across session restart, preserving both attempts',async t=>{
 const f=await fixture(t);const parent=await f.query([f.claimId],'invalid original JSON');
 const restored=new Map();bioproblemExtension({registerTool:()=>{},on:(name,handler)=>restored.set(name,handler),appendEntry:()=>{}});
 restored.get('session_start')({}, {sessionManager:{getBranch:()=>entries.filter(e=>e.data.problemId===f.problemId||e.data.scope?.problemId===f.problemId)}});
 const runId='synthetic-resumed-run';
 await restored.get('tool_result')({toolName:'subagent',input:{action:'resume',id:parent,message:'Return the same scoped result using structured_output',async:true},details:{runId,asyncId:runId,results:[]},content:[],isError:false});
 await restored.get('tool_result')({toolName:'bg_wait',input:{},details:{completions:[{runId,state:'complete',success:true,results:[{success:true,structuredOutput:JSON.parse(paperQueryResult(f.sourceId,[f.claimId]))}]}]},content:[],isError:false});
 const state=await call('bioproblem_read',{problemId:f.problemId,view:'full'});const queries=state.paperAgents[0].paperQueries;
 assert.equal(queries.find(q=>q.runId===parent).status,'invalid_result');
 const resumed=queries.find(q=>q.runId===runId);assert.equal(resumed.status,'completed');assert.equal(resumed.resumedFromRunId,parent);
 assert.deepEqual(resumed.claimIds,[f.claimId]);assert.equal(resumed.contextVersion,1);
 assert.notEqual(resumed.promptSha256,queries.find(q=>q.runId===parent).promptSha256);
 // Duplicate notifications cannot create a second completion record.
 await restored.get('tool_result')({toolName:'bg_wait',input:{},details:{completions:[{runId,state:'complete',output:paperQueryResult(f.sourceId,[f.claimId])}]},content:[],isError:false});
 assert.equal((await call('bioproblem_read',{problemId:f.problemId,view:'full'})).paperAgents[0].paperQueries.filter(q=>q.runId===runId).length,1);
 const failedRun='synthetic-failed-resume';
 await restored.get('tool_result')({toolName:'subagent',input:{action:'resume',id:parent,message:'Still same scope',async:true},details:{runId:failedRun,results:[]},content:[],isError:false});
 await restored.get('tool_result')({toolName:'bg_wait',input:{},details:{completions:[{runId:failedRun,state:'failed',success:false,output:paperQueryResult(f.sourceId,[f.claimId])}]},content:[],isError:false});
 assert.equal((await call('bioproblem_read',{problemId:f.problemId,view:'full'})).paperAgents[0].paperQueries.find(q=>q.runId===failedRun).status,'failed');
 const path=resolve(root,'.bioproblem/workspaces',f.problemId,'problem.json');const updated=JSON.parse(readFileSync(path,'utf8'));updated.contextVersion=2;writeFileSync(path,JSON.stringify(updated));
 assert.equal(restored.get('tool_call')({toolName:'subagent',input:{action:'resume',id:parent,message:'Repair'}}).block,true);
});

test('path-only completion waits for native terminal status and then records the captured domain result',async t=>{
 const f=await fixture(t);const asyncDir=mkdtempSync(resolve(tmpdir(),'bioproblem-query-notify-'));
 t.after(()=>rmSync(asyncDir,{recursive:true,force:true}));const runId='synthetic-path-only-run';
 const path=resolve(asyncDir,'output.json');writeFileSync(path,paperQueryResult(f.sourceId,[f.claimId]));
 const status={runId,state:'complete',processTerminal:{state:'pending'},artifactsDir:f.resourceDir,steps:[{exitCode:0,structuredOutputPath:path}]};
 writeFileSync(resolve(asyncDir,'status.json'),JSON.stringify(status));
 await handlers.get('tool_result')({toolName:'subagent',input:{agent:'paper-agent',async:true,task:`MODE: query\nProblem: ${f.problemId}\nPackage: ${f.resourceDir.replaceAll('\\','/')}\nClaims: ${f.claimId}`},details:{runId,asyncDir,results:[]},content:[],isError:false});
 await handlers.get('tool_result')({toolName:'bg_wait',input:{},details:{completions:[{runId,state:'complete',success:true,results:[{success:true,structuredOutputPath:path}]}]},content:[],isError:false});
 assert.equal((await call('bioproblem_read',{problemId:f.problemId,view:'full'})).paperAgents[0].paperQueries.some(q=>q.runId===runId),false);
 status.processTerminal={state:'observed',runId};writeFileSync(resolve(asyncDir,'status.json'),JSON.stringify(status));
 const query=(await call('bioproblem_read',{problemId:f.problemId,view:'full'})).paperAgents[0].paperQueries.find(q=>q.runId===runId);
 assert.equal(query.status,'completed');
});

test("a registered source-index sourceId binds current paper evidence", async (t) => {
  const f = await fixture(t);
  const statePath = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.evidence.find((item) => item.evidenceId === f.evidenceId).sourceId = "synthetic-source";
  writeFileSync(statePath, JSON.stringify(state));
  const out = await check(f);
  assert.match(out.renderedText, /Synthetic reply resource/);
});

test("registered manifest identifiers bind PMID evidence to the paper resource", async (t) => {
  const f = await fixture(t, true, undefined, { doi: "10.1000/synthetic-paper", pmid: "12345678", pmcid: "PMC1234567" });
  const statePath = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.evidence.find((item) => item.evidenceId === f.evidenceId).sourceId = "PMID:12345678";
  writeFileSync(statePath, JSON.stringify(state));
  const out = await check(f);
  assert.match(out.renderedText, /Synthetic reply resource/);
  assert.match(out.renderedText, /pubmed\.ncbi\.nlm\.nih\.gov\/12345678/);
});

test("a new evidence resource cannot be registered without a persistent build task", async (t) => {
  const f = await fixture(t, false);
  await assert.rejects(
    call("bioproblem_register_paper_agent", { problemId: f.problemId, paperAgentId: f.paperAgentId }),
    /matching persistent.*build task/i,
  );
});

test("new resource registration requires recorded build phases while an unfinished method branch remains independent", async (t) => {
  const f = await fixture(t, false);
  const manifestPath = resolve(root, ".bioproblem/paper-agents", f.paperAgentId, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.executableMethod = { dockerImageDigest: `sha256:${"a".repeat(64)}`, sourceRevision: "synthetic-not-executed",
    toolNames: ["unavailable_method"], validationReportSha256: "b".repeat(64) };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const task = await call("bioproblem_create_paper_agent_build_task", {
    problemId: f.problemId, paperAgentId: f.paperAgentId, paperId: f.sourceId,
    title: "Synthetic build-stage fixture", paperReference: f.sourceId,
    claimIds: [f.claimId], capabilities: ["paper_resources", "method_tools"],
  });
  t.after(() => rmSync(resolve(root, ".bioproblem/paper-agent-builds", task.taskId), { recursive: true, force: true }));
  await assert.rejects(call("bioproblem_register_paper_agent", { problemId: f.problemId, paperAgentId: f.paperAgentId }), /build.*stage|source_discovery/i);
  for (const stage of ["source_discovery", "paper_resource_preparation", "paper_resource_review"]) {
    await call("bioproblem_update_paper_agent_build_stage", { problemId: f.problemId, taskId: task.taskId,
      stage, status: "passed", summary: "Synthetic phase artifact only", artifactPaths: [resolve(f.resourceDir, "SKILL.md").slice(root.length + 1).replaceAll("\\", "/")] });
  }
  const registration = await call("bioproblem_register_paper_agent", { problemId: f.problemId, paperAgentId: f.paperAgentId });
  assert.equal(registration.evidenceResourceStatus, "ready");
  assert.equal(registration.executableMethodStatus, "blocked");
  await assert.rejects(call("bioproblem_run_paper_method", { problemId: f.problemId, paperAgentId: f.paperAgentId,
    claimIds: [f.claimId], toolName: "unavailable_method", argumentsJson: "{}" }), /registered method capability.*unavailable/i);
});

test("an already registered paper cannot bypass an unfinished matching resource task", async (t) => {
  const f = await fixture(t);
  const task = await call("bioproblem_create_paper_agent_build_task", { problemId: f.problemId,
    paperAgentId: f.paperAgentId, paperId: f.sourceId, title: "Synthetic unfinished resource task",
    paperReference: f.sourceId, claimIds: [f.claimId], capabilities: ["paper_resources"] });
  t.after(() => rmSync(resolve(root, ".bioproblem/paper-agent-builds", task.taskId), { recursive: true, force: true }));
  await assert.rejects(check(f, { use: "current_support" }), /resource.*ready|registered.*source|resource.*registered/i);
});

test("reply citations are rendered from saved Claim, source, locator and current applicability without mutating state", async (t) => {
  const f = await fixture(t);
  const path = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  await check(f, {}); // Persist the separate review before testing read-only preparation.
  const before = readFileSync(path, "utf8");
  const out = await call('bioproblem_prepare_reply', { problemId: f.problemId, contextVersion: 1,
    statements: [{ claimId: f.claimId, text: 'Synthetic statement', evidenceIds: [f.evidenceId], use: 'current_support' }] });
  assert.match(out.renderedText, /Synthetic reply resource/);
  assert.match(out.renderedText, /\[来源 1\]/);
  assert.doesNotMatch(out.renderedText.replace(/\]\([^\n]*?\)/g, "]"), /(?:cl_|ev_|run_)[a-f0-9]{32}/);
  assert.equal(out.references[0].sourceRecordId, f.evidenceId);
  assert.match(out.renderedText, /Methods 2\.4; Figure 1a/);
  assert.match(out.renderedText, /定位待核对/);
  assert.equal(out.statements[0].claimId, f.claimId);
  assert.equal(out.semanticValidation, false);
  assert.deepEqual(out.summary.evidence, { total: 1, active: 1, superseded: 0 });
  assert.equal(readFileSync(path, "utf8"), before);
});

test("cited database ToolRuns link to the Claim without repeating the current context version", async (t) => {
  const f = await fixture(t);
  const path = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  const toolRunId = `run_${randomUUID().replaceAll("-", "")}`;
  state.toolRuns.push({ toolRunId, operation: "gene_summary", status: "ok", source: "NCBI Gene",
    sourceUrl: "https://www.ncbi.nlm.nih.gov/gene/7940", contextVersion: 1, claimIds: [],
    query: { geneName: "LST1", species: "Homo" }, data: { uid: "7940" }, observedAt: new Date().toISOString() });
  writeFileSync(path, JSON.stringify(state));
  await assert.rejects(check(f, { toolRunIds: [toolRunId] }), /ToolRun is not linked to this Claim/i);
  state.toolRuns.find((run) => run.toolRunId === toolRunId).claimIds = [f.claimId];
  writeFileSync(path, JSON.stringify(state));
  const out = await check(f, { toolRunIds: [toolRunId] });
  assert.doesNotMatch(out.renderedText, /背景版本 v1/);
  assert.match(out.renderedText, /NCBI Gene/);
});

test("observed shell database requests are trace-only unless paired with Claim-linked database Evidence", async (t) => {
  const f = await fixture(t);
  await handlers.get("tool_result")({ toolName: "bioproblem_create", input: { problemId: f.problemId }, isError: false,
    details: { problemId: f.problemId }, content: [{ type: "text", text: "Synthetic problem created" }] });
  const command = "curl -s https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=gene&id=7940";
  await handlers.get("tool_result")({ toolName: "bash", input: { command }, isError: false,
    content: [{ type: "text", text: "{\"result\":{\"uid\":\"7940\"}}" }] });
  const path = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  const observedRun = state.toolRuns.find((run) => run.operation === "external_database_request");
  assert.ok(observedRun);
  assert.equal(observedRun.status, "response_observed");
  assert.equal(observedRun.contextVersion, 1);
  assert.deepEqual(observedRun.claimIds, []);
  await assert.rejects(check(f, { evidenceIds: [f.evidenceId], toolRunIds: [observedRun.toolRunId], use: "source_boundary" }), /query trace only/i);
  const { evidence } = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: f.claimId,
    claimText: "Synthetic condition-specific Claim", evidenceText: "NCBI record 7940", sourceType: "database",
    sourceId: "https://www.ncbi.nlm.nih.gov/gene/7940", locator: "Gene ID 7940", proposedStance: "unclear" });
  const out = await check(f, { evidenceIds: [evidence.evidenceId], toolRunIds: [observedRun.toolRunId], use: "source_boundary" });
  assert.match(out.renderedText, /ncbi\.nlm\.nih\.gov/i);
});

test("a build-task directory removed during a registry scan does not hide a ready paper source", async (t) => {
  const f = await fixture(t);
  const staleTask = resolve(root, ".bioproblem/paper-agent-builds", `pab_${randomUUID().replaceAll("-", "")}`);
  mkdirSync(staleTask, { recursive: true });
  t.after(() => rmSync(staleTask, { recursive: true, force: true }));
  await assert.doesNotReject(check(f, {}));
});

test("inference prefix is rendered once when the model already labels the statement", async (t) => {
  const f = await fixture(t);
  const out = await check(f, { text: '推断：Synthetic inference', use: 'inference' });
  assert.match(out.renderedText, /^Synthetic inference/);
  assert.doesNotMatch(out.renderedText, /^推断：/);
  assert.doesNotMatch(out.renderedText, /推断：推断：/);
});

test("reply preparation rejects unbound, cross-Claim and superseded citations", async (t) => {
  const f = await fixture(t);
  await assert.rejects(check(f, { evidenceIds: [] }), /source binding/i);
  const other = await call("bioproblem_create_claim", { problemId: f.problemId, text: "Other Claim" });
  await assert.rejects(check(f, { claimId: other.claimId }), /belong.*Claim/i);
  const replacement = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: f.claimId,
    claimText: "Synthetic Claim", evidenceText: "Synthetic correction", sourceType: "paper", sourceId: "package:reply-fixture",
    locator: "Figure 1b", proposedStance: "unclear" });
  await call("bioproblem_supersede_evidence", { problemId: f.problemId, evidenceId: f.evidenceId,
    replacementEvidenceId: replacement.evidence.evidenceId, reason: "Synthetic correction" });
  await assert.rejects(check(f, {}), /superseded/i);
});

test("historical and mismatching sources can explain boundaries but cannot support the current Claim", async (t) => {
  const f = await fixture(t);
  await call("bioproblem_update_context", { problemId: f.problemId, facts: [{ key: "cell_model", value: "Changed model", source: "file" }] });
  await assert.rejects(check(f, {}), /current context version/i);
  await assert.rejects(check(f, {}, 2), /context.eligible/i);
  await assert.rejects(check(f, { use: "source_boundary" }, 2), /completed.*query/i);
  await f.query();
  const historical = await check(f, { use: "source_boundary" }, 2);
  assert.match(historical.renderedText, /背景适用性待复核/);
  await call("bioproblem_review_claim_context", { problemId: f.problemId, claimId: f.claimId, contextVersion: 2,
    scope: "out_of_scope", reason: "Different model", evidenceAssessments: [{ evidenceId: f.evidenceId,
      applicability: "not_applicable", reason: "Different model" }] });
  await assert.rejects(check(f, {}, 2), /context.eligible/i);
  assert.match((await check(f, { use: "source_boundary" }, 2)).renderedText, /研究问题范围外/);
  await call("bioproblem_review_claim_context", { problemId: f.problemId, claimId: f.claimId, contextVersion: 2,
    scope: "in_scope", reason: "Synthetic explicit matching reassessment", evidenceAssessments: [{ evidenceId: f.evidenceId,
      applicability: "applicable", reason: "Synthetic compatible conditions" }] });
  await f.query();
  assert.doesNotMatch((await check(f, {}, 2)).renderedText, /背景适用性/);
});

test("an evidence gap needs no source proving absence and can cite a search only as a trace", async (t) => {
  const f = await fixture(t);
  const { evidence } = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: f.claimId,
    claimText: "Synthetic Claim", evidenceText: "The required readout was not reported", sourceType: "paper",
    sourceId: f.sourceId, locator: "Methods 2.5", proposedStance: "unclear", paperAgentStatus: "no_direct_evidence" });
  await assert.rejects(check(f, { evidenceIds: [evidence.evidenceId] }), /affirmative support/i);
  const { claimId: gapClaimId } = await call("bioproblem_create_claim", { problemId: f.problemId, text: "Synthetic open evidence-gap Claim" });
  const gap = await check(f, { claimId: gapClaimId, text: "当前收集材料尚未确立该 Claim；这不表示其他文献不存在。",
    evidenceIds: [], toolRunIds: [], use: "evidence_gap" });
  assert.match(gap.renderedText, /现有材料尚不足以判断：Synthetic open evidence-gap Claim/);
  assert.deepEqual(gap.references, []);
  assert.doesNotMatch(gap.renderedText, /来源与定位/);
  const statePath = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  let state = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(state.claims.find((claim) => claim.claimId === gapClaimId).status, "open");
  const traceId = `run_${randomUUID().replaceAll("-", "")}`;
  state.toolRuns.push({ toolRunId: traceId, operation: "pubmed_candidates", status: "ok", source: "PubMed",
    sourceUrl: "https://pubmed.ncbi.nlm.nih.gov/", contextVersion: state.contextVersion, claimIds: [gapClaimId],
    query: { operation: "pubmed_candidates", term: "synthetic candidate trace" }, data: "PMID:12345678\nTitle: Unreviewed candidate",
    observedAt: new Date().toISOString() });
  writeFileSync(statePath, JSON.stringify(state));
  const tracedGap = await check(f, { claimId: gapClaimId, text: "当前收集材料尚未确立该 Claim；此次 PubMed 检索的候选尚未核读。",
    evidenceIds: [], toolRunIds: [traceId], use: "evidence_gap" });
  assert.match(tracedGap.renderedText, /PubMed/);
  assert.match(tracedGap.references[0].text, /数据库/);
  assert.equal(JSON.parse(readFileSync(statePath, "utf8")).claims.find((claim) => claim.claimId === gapClaimId).status, "open");
  await assert.rejects(check(f, { claimId: gapClaimId, evidenceIds: [], toolRunIds: ["run_missing"], use: "evidence_gap" }), /Unknown ToolRun/i);
  const unlocated = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: f.claimId,
    claimText: "Synthetic Claim", evidenceText: "Unlocated candidate", sourceType: "paper",
    sourceId: "package:reply-fixture", locator: "", proposedStance: "supports", paperAgentStatus: "evidence_found" });
  await assert.rejects(check(f, { evidenceIds: [unlocated.evidence.evidenceId] }), /located Evidence/i);
});

test("affirmative paper use requires a registered source capability with intact resource hashes", async (t) => {
  const f = await fixture(t);
  const { evidence } = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: f.claimId,
    claimText: "Synthetic Claim", evidenceText: "A new unprepared paper candidate", sourceType: "paper",
    sourceId: "PMID:12345678", locator: "Figure 2", proposedStance: "supports", paperAgentStatus: "evidence_found" });
  await assert.rejects(check(f, { evidenceIds: [evidence.evidenceId] }), /registered.*Paper Agent/i);
  await assert.rejects(check(f, { evidenceIds: [evidence.evidenceId], use: "inference" }), /registered.*Paper Agent/i);
  await assert.rejects(check(f, { evidenceIds: [evidence.evidenceId], use: "source_boundary" }), /registered.*Paper Agent/i);
  writeFileSync(resolve(f.resourceDir, "SKILL.md"), "Altered synthetic resource");
  await assert.rejects(check(f, {}), /registered.*Paper Agent/i);
});

test("a registered resource is not a completed, Claim-scoped paper query", async (t) => {
  const f = await fixture(t);
  const path = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  let state = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(state.paperAgents[0].paperQueries?.length, 1);
  assert.match(state.paperAgents[0].paperQueries[0].resultSha256, /^[a-f0-9]{64}$/);
  const other = await call("bioproblem_create_claim", { problemId: f.problemId, text: "A new scoped question" });
  const { evidence } = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: other.claimId,
    claimText: "A new scoped question", evidenceText: "Synthetic new scoped result", sourceType: "paper",
    sourceId: f.sourceId, locator: "Figure 3", proposedStance: "supports", paperAgentStatus: "evidence_found" });
  await assert.rejects(check(f, { claimId: other.claimId, evidenceIds: [evidence.evidenceId] }), /completed.*query/i);
  await handlers.get("tool_result")({ toolName: "subagent", isError: false, input: { action: "get_result", runId: "sa-unobserved" },
    details: { convId: "sa-unobserved", streaming: false, state: "done", output: "An unobserved child" }, content: [] });
  assert.equal(JSON.parse(readFileSync(path, "utf8")).paperAgents[0].paperQueries.length, 1);
  await handlers.get("tool_result")({ toolName: "subagent", isError: false, input: { action: "spawn", type: "paper-agent",
    prompt: `MODE: query\nProblem: ${f.problemId}\nPackage: ${f.resourceDir.replaceAll("\\", "/")}\nClaims: ${other.claimId}` },
    details: { convId: "sa-failed" }, content: [] });
  await handlers.get("tool_result")({ toolName: "subagent", isError: false, input: { action: "get_result", runId: "sa-failed" },
    details: { convId: "sa-failed", streaming: false, state: "done", error: "Connection error", output: "Partial" }, content: [] });
  state = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(state.paperAgents[0].paperQueries.length, 2);
  assert.equal(state.paperAgents[0].paperQueries[1].status, "failed");
  await f.query([other.claimId]);
  assert.match((await check(f, { claimId: other.claimId, evidenceIds: [evidence.evidenceId] })).renderedText, /Figure 3/);
  await call("bioproblem_register_paper_agent", { problemId: f.problemId, paperAgentId: f.paperAgentId });
  state = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(state.paperAgents[0].paperQueries.length, 3);
  assert.equal(state.paperAgents[0].paperQueries[2].status, "completed");
});

test("paper query repair text and empty results are audited but cannot authorize a Claim", async (t) => {
  const f = await fixture(t);
  const other = await call("bioproblem_create_claim", { problemId: f.problemId, text: "A second scoped question" });
  await f.query([other.claimId], "Both calls need sourceType and sourceId. Re-issuing with those fields.");
  await f.query([other.claimId], "");
  const { evidence } = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: other.claimId,
    claimText: "A second scoped question", evidenceText: "Synthetic second result", sourceType: "paper",
    sourceId: f.sourceId, locator: "Figure 3", proposedStance: "supports", paperAgentStatus: "evidence_found" });
  await assert.rejects(check(f, { claimId: other.claimId, evidenceIds: [evidence.evidenceId] }), /completed.*query/i);
  const state = JSON.parse(readFileSync(resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json"), "utf8"));
  assert.deepEqual(state.paperAgents[0].paperQueries.map(query => query.status), ["completed", "invalid_result", "no_result"]);
  const summary = await call("bioproblem_read", { problemId: f.problemId, view: "summary" });
  assert.equal(summary.summary.paperQueries, 1);
  assert.equal(summary.summary.paperQueryAttempts, 3);
});

test("paper query result must match the registered paper and every delegated Claim", async (t) => {
  const f = await fixture(t);
  const other = await call("bioproblem_create_claim", { problemId: f.problemId, text: "A second scoped question" });
  const mismatchedPaper = JSON.parse(paperQueryResult(f.sourceId, [other.claimId]));
  mismatchedPaper.paper_id = "PMID:00000000";
  await f.query([other.claimId], JSON.stringify(mismatchedPaper));
  const wrongClaims = JSON.parse(paperQueryResult(f.sourceId, [f.claimId]));
  await f.query([other.claimId], JSON.stringify(wrongClaims));
  const duplicateClaimIds = JSON.parse(paperQueryResult(f.sourceId, [f.claimId, other.claimId]));
  duplicateClaimIds.claim_ids = [f.claimId, f.claimId];
  await f.query([f.claimId, other.claimId], JSON.stringify(duplicateClaimIds));
  const state = JSON.parse(readFileSync(resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json"), "utf8"));
  assert.deepEqual(state.paperAgents[0].paperQueries.map(query => query.status), ["completed", "invalid_result", "invalid_result", "invalid_result"]);
});

test("paper query accepts per-Claim evidence status without an aggregate status", async (t) => {
  const f = await fixture(t);
  const result = { paper_id: f.sourceId, claim_ids: [f.claimId],
    recorded_evidence_ids: [f.evidenceId],
    claim_results: [{ claim_id: f.claimId, evidence_status: "evidence_found", recorded_evidence_ids: [f.evidenceId] }] };
  await f.query([f.claimId], JSON.stringify(result));
  await f.query([f.claimId], JSON.stringify({ ...result,
    claim_results: { [f.claimId]: { evidence_status: "evidence_found", recorded_evidence_ids: [f.evidenceId] } } }));
  const state = JSON.parse(readFileSync(resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json"), "utf8"));
  assert.deepEqual(state.paperAgents[0].paperQueries.map(query => query.status), ["completed", "completed", "completed"]);
});

test("recording an exact same-context Evidence candidate is idempotent but distinct locators remain separate", async (t) => {
  const f = await fixture(t);
  const duplicate = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: f.claimId,
    claimText: "Synthetic condition-specific Claim", evidenceText: "Synthetic located result", sourceType: "paper",
    sourceId: f.sourceId, locator: "Methods 2.4; Figure 1a", locatorType: "unspecified",
    proposedStance: "partly_supports", paperAgentStatus: "evidence_found", experimentContext: "", limitations: [] });
  assert.equal(duplicate.evidence.evidenceId, f.evidenceId);
  assert.equal(duplicate.deduplicated, true);
  const distinct = await call("bioproblem_record_evidence", { problemId: f.problemId, claimId: f.claimId,
    claimText: "Synthetic condition-specific Claim", evidenceText: "Synthetic located result", sourceType: "paper",
    sourceId: f.sourceId, locator: "Methods 2.4; Figure 1b", locatorType: "unspecified",
    proposedStance: "partly_supports", paperAgentStatus: "evidence_found", experimentContext: "", limitations: [] });
  assert.notEqual(distinct.evidence.evidenceId, f.evidenceId);
  const state = JSON.parse(readFileSync(resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json"), "utf8"));
  assert.equal(state.evidence.filter(item => item.claimId === f.claimId).length, 2);
});


test("database entries and method output files have readable references while IDs remain internal", async (t) => {
  const f = await fixture(t);
  const path = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  const dbId = `run_${"1".repeat(32)}`, methodId = `run_${"2".repeat(32)}`;
  state.toolRuns.push({ toolRunId: dbId, source: "NCBI Gene", operation: "gene_summary", status: "ok", contextVersion: 1,
    claimIds: [f.claimId],
    query: { geneName: "HIF1A", species: "Homo" }, data: { uid: "3091" } });
  const outputPath = `.bioproblem/workspaces/${f.problemId}/method-runs/${methodId}/output/activity.csv`;
  mkdirSync(resolve(root, outputPath, ".."), { recursive: true });
  const output = "gene,score\nHIF1A,1\n";writeFileSync(resolve(root, outputPath), output);
  state.toolRuns.push({ toolRunId: methodId, source: "paper_method", operation: "paper_method", status: "ok",
    claimIds: [f.claimId], query: { toolName: "compute_activity" }, outputArtifacts: [{ path: outputPath,
      sizeBytes: Buffer.byteLength(output), sha256: createHash("sha256").update(output).digest("hex") }] });
  writeFileSync(path, JSON.stringify(state));
  const out = await check(f, { evidenceIds: [], toolRunIds: [dbId, methodId], use: "source_boundary" });
  assert.match(out.renderedText, /NCBI Gene.*HIF1A.*3091/);
  assert.match(out.renderedText, /https:\/\/www.ncbi.nlm.nih.gov\/gene\/3091/);
  assert.match(out.renderedText, /方法执行：compute_activity/);
  assert.match(out.renderedText, /\[activity.csv\].*activity.csv/);
  assert.match(out.renderedText, /activity\.csv/);
  assert.doesNotMatch(out.renderedText, /不能独立证明生物学因果关系/);
  assert.doesNotMatch(out.renderedText.replace(/\]\([^\n]*?\)/g, "]"), /(?:cl_|ev_|run_)[a-f0-9]{32}/);
  assert.equal(out.references.length, 2);
  await assert.rejects(check(f, { text: `Internal ${f.claimId}` }), /Internal identifiers/);
  const other = await call("bioproblem_create_claim", { problemId: f.problemId, text: "Other method scope" });
  await assert.rejects(check(f, { claimId: other.claimId, evidenceIds: [], toolRunIds: [methodId], use: "source_boundary" }), /not linked to this Claim/);
});


const settlePrepared = async (f, out) => {
  await handlers.get("tool_result")({ toolName: "bioproblem_prepare_reply", input: { problemId: f.problemId },
    content: [{ type: "text", text: JSON.stringify(out) }], isError: false });
  return () => handlers.get("agent_before_settle")({ outcome: "completed", context: { contextMessages: [
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: out.renderedText }] },
  ] } }, { sessionManager: { getSessionFile: () => "fresh-receipt.jsonl" } });
};

test("same-version applicability changes invalidate an already prepared reply", async (t) => {
  const f = await fixture(t), out = await check(f, {}), settle = await settlePrepared(f, out);
  assert.equal(settle(), undefined);
  await call("bioproblem_review_claim_context", { problemId: f.problemId, claimId: f.claimId, contextVersion: 1,
    scope: "out_of_scope", reason: "Synthetic revised applicability", evidenceAssessments: [{ evidenceId: f.evidenceId,
      applicability: "not_applicable", reason: "Synthetic mismatch" }] });
  assert.notEqual(settle(), undefined);
});

test("a changed paper resource invalidates a prepared reply even when problem JSON is unchanged", async (t) => {
  const f = await fixture(t), out = await check(f, {}), settle = await settlePrepared(f, out);
  assert.equal(settle(), undefined);
  writeFileSync(resolve(f.resourceDir, "SKILL.md"), "Modified source after reply preparation");
  assert.notEqual(settle(), undefined);
});

async function methodFixture(t) {
  const f = await fixture(t);
  const runId = `run_${"3".repeat(32)}`;
  const artifactPath = `.bioproblem/workspaces/${f.problemId}/method-runs/${runId}/output/result.csv`;
  const path = resolve(root, artifactPath);mkdirSync(resolve(path, ".."), { recursive: true });
  const content = "gene,score\nSTAT1,1\n";writeFileSync(path, content);
  const statePath = resolve(root, ".bioproblem/workspaces", f.problemId, "problem.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.toolRuns.push({ toolRunId: runId, operation: "paper_method", status: "completed", claimIds: [f.claimId], contextVersion: 1,
    query: { toolName: "fixture_method", inputFiles: [] }, outputArtifacts: [{ path: artifactPath, sizeBytes: Buffer.byteLength(content),
      sha256: createHash("sha256").update(content).digest("hex") }] });
  writeFileSync(statePath, JSON.stringify(state));
  return { ...f, runId, path };
}

test("method_result binds a completed calculation directly and renders actual output links", async (t) => {
  const f = await methodFixture(t);
  const out = await check(f, { evidenceIds: [], toolRunIds: [f.runId], use: "method_result", text: "This calculation returned a score of 1." });
  assert.match(out.renderedText, /This calculation returned a score of 1/);
  assert.match(out.renderedText, /\[result\.csv\]\(<.*method-runs\/.*output\/result\.csv>\)/);
  assert.match(out.renderedText, /result\.csv/);
  assert.doesNotMatch(out.renderedText, /不能独立证明生物学因果关系/);
  assert.doesNotMatch(out.renderedText, /来源范围\/边界：/);
  const visible = out.renderedText.replace(/\]\(<[^>]*>\)/g, ']');
  assert.doesNotMatch(visible, /(?:cl_|ev_|run_)[a-f0-9]{4,32}/);
  assert.equal((await settlePrepared(f, out))(), undefined);
  await assert.rejects(check(f, { evidenceIds: [], toolRunIds: [f.runId], use: "current_support" }), /use method_result/);
  await assert.rejects(check(f, { toolRunIds: [f.runId], use: "method_result" }), /not copied Evidence/);
});

test("method_result rejects failed, historical, unlinked or missing-output runs", async (t) => {
  const f = await methodFixture(t);
  const input = { evidenceIds: [], toolRunIds: [f.runId], use: "method_result" };
  const path = resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json');
  const original = JSON.parse(readFileSync(path, 'utf8'));
  for (const [patch, error] of [
    [{ status: 'failed' }, /completed paper method/],
    [{ operation: 'gene_summary' }, /completed paper method/],
    [{ contextVersion: 0 }, /current background/],
    [{ claimIds: [] }, /not linked to this Claim/],
    [{ outputArtifacts: [] }, /hash-checked output/],
    [{ query: { toolName: 'fixture_method' } }, /recorded input identities/],
  ]) {
    const state = structuredClone(original); Object.assign(state.toolRuns.at(-1), patch);
    writeFileSync(path, JSON.stringify(state));
    await assert.rejects(check(f, input), error);
  }
  writeFileSync(path, JSON.stringify(original));
  writeFileSync(f.path, 'changed output');
  await assert.rejects(check(f, input), /integrity/);
});

test("method_result rejects changed method inputs and retains exact-text review", async (t) => {
  const f = await methodFixture(t), path = resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json');
  const inputDir = resolve(root, '.bioproblem/workspaces', f.problemId, 'inputs'); mkdirSync(inputDir, { recursive: true });
  const inputPath = resolve(inputDir, 'data.csv'), content = 'value\n1\n'; writeFileSync(inputPath, content);
  const state = JSON.parse(readFileSync(path, 'utf8'));
  state.toolRuns.at(-1).query.inputFiles = [{ path: 'data.csv', sizeBytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex') }];
  writeFileSync(path, JSON.stringify(state));
  const input = { problemId: f.problemId, contextVersion: 1, statements: [{ claimId: f.claimId, text: 'This calculation returned 1.', use: 'method_result', toolRunIds: [f.runId] }] };
  await assert.rejects(call('bioproblem_prepare_reply', input), /source check/i);
  await recordFixtureReviews(call, input);
  const out = await call('bioproblem_prepare_reply', input), settle = await settlePrepared(f, out);
  assert.equal(settle(), undefined);
  await assert.doesNotReject(call('bioproblem_export_report', { problemId: f.problemId }));
  await assert.rejects(call('bioproblem_prepare_reply', { ...input, statements: [{ ...input.statements[0],
    text: 'Unreviewed alteration', review: undefined }] }), /source check/i);
  writeFileSync(inputPath, 'value\n2\n');
  assert.notEqual(settle(), undefined);
  await assert.rejects(call('bioproblem_export_report', { problemId: f.problemId }), /input integrity/);
  await assert.rejects(call('bioproblem_prepare_reply', input), /input integrity/);
});

test("method output citations require intact files, not just an output path record", async (t) => {
  const f = await methodFixture(t);
  const entry = { evidenceIds: [], toolRunIds: [f.runId], use: "source_boundary" };
  const out = await check(f, entry), settle = await settlePrepared(f, out);
  assert.equal(settle(), undefined, "Internal IDs in link destinations are not visible ID leakage.");
  writeFileSync(f.path, "gene,score\nSTAT1,9\n");
  assert.notEqual(settle(), undefined);
  await assert.rejects(check(f, entry), /artifact.*(integrity|hash|match)/i);
  rmSync(f.path);
  await assert.rejects(check(f, entry), /artifact|ENOENT/i);
});

test("tool Evidence cites a readable method name without exposing its internal run ID", async (t) => {
  const f = await methodFixture(t);
  const { evidence } = await call('bioproblem_record_evidence', { problemId: f.problemId, claimId: f.claimId,
    claimText: 'Synthetic condition-specific Claim', evidenceText: 'Synthetic method output',
    sourceType: 'tool', sourceId: f.runId, locator: `method-runs/${f.runId}/output/result.csv`,
    proposedStance: 'supports', paperAgentStatus: 'evidence_found' });
  const out = await check(f, { evidenceIds: [evidence.evidenceId], use: 'source_boundary' });
  assert.match(out.renderedText, /方法输出：fixture_method/);
  assert.doesNotMatch(out.renderedText, new RegExp(f.runId));
});

test("local method-output Evidence displays a filename instead of workspace identifiers", async (t) => {
  const f = await methodFixture(t);
  const source = `.bioproblem/workspaces/${f.problemId}/method-runs/${f.runId}/output/result.csv`;
  const { evidence } = await call('bioproblem_record_evidence', { problemId: f.problemId, claimId: f.claimId,
    claimText: 'Synthetic condition-specific Claim', evidenceText: 'Synthetic method output',
    sourceType: 'tool', sourceId: source, locator: `${source}, gene=STAT1`,
    proposedStance: 'supports', paperAgentStatus: 'evidence_found' });
  const out = await check(f, { evidenceIds: [evidence.evidenceId], use: 'source_boundary' });
  const visible = out.renderedText.replace(/\]\(<[^>]*>\)/g, ']');
  assert.match(visible, /方法输出：result\.csv/);
  assert.doesNotMatch(visible, new RegExp(`${f.problemId}|${f.runId}`));
});

test("user-context Evidence displays a readable label instead of a problem identifier", async (t) => {
  const f = await fixture(t);
  const { evidence } = await call('bioproblem_record_evidence', { problemId: f.problemId, claimId: f.claimId,
    claimText: 'Synthetic condition-specific Claim', evidenceText: 'Synthetic user context',
    sourceType: 'user', sourceId: `problem context (${f.problemId})`, locator: `context ${f.problemId}`,
    proposedStance: 'supports', paperAgentStatus: 'evidence_found' });
  const out = await check(f, { evidenceIds: [evidence.evidenceId], use: 'source_boundary' });
  assert.match(out.renderedText, /用户提供的研究背景与材料/);
  assert.doesNotMatch(out.renderedText, new RegExp(f.problemId));
});


test("an observed completed paper query requires a receipt even without citation markers", async (t) => {
  handlers.get("before_agent_start")({ systemPrompt: "Synthetic paper parent" });
  const f = await fixture(t);
  await handlers.get("tool_result")({ toolName: "bioproblem_read", input: { problemId: f.problemId }, content: [], isError: false });
  const event = { outcome: "completed", context: { contextMessages: [
    { role: "user", content: "Synthetic paper question" },
    { role: "toolResult", toolName: "subagent", content: [] },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Scientific conclusion with no references." }] },
  ] } };
  assert.notEqual(handlers.get("agent_before_settle")(event, { sessionManager: { getSessionFile: () => "paper-parent.jsonl" } }), undefined);
});

test('a prepared reply cannot authorize an appended unbound assertion or a later uncited final', async (t) => {
  const f = await fixture(t), out = await check(f, {});
  await settlePrepared(f, out);
  for (const text of [out.renderedText + '\nUnbound additional scientific assertion.', 'Uncited final scientific conclusion.']) {
    const event = { outcome: 'completed', context: { contextMessages: [
      { role: 'user', content: 'Synthetic question' },
      { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: out.renderedText }] },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] },
    ] } };
    assert.notEqual(handlers.get('agent_before_settle')(event, { sessionManager: { getSessionFile: () => 'fixture.jsonl' } }), undefined);
  }
});

test('pending paper query scope is restored from the selected canonical branch and completion is idempotent', async (t) => {
  const f = await fixture(t);
  const entries = [], restored = new Map();
  const localHandlers = new Map();
  const setup = (handlers) => bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler),
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }) });
  setup(localHandlers);
  const runId = `sa-${randomUUID().replaceAll('-', '')}`;
  await localHandlers.get('tool_result')({ toolName: 'subagent', isError: false,
    input: { action: 'spawn', type: 'paper-agent', prompt: `MODE: query\nProblem: ${f.problemId}\nPackage: ${resolve(f.resourceDir).replaceAll('\\', '/')}\nClaims: ${f.claimId}` },
    details: { convId: runId }, content: [] });
  assert.equal(entries[0]?.customType, 'bioproblem_paper_query_started');
  setup(restored);
  restored.get('session_start')({}, { sessionManager: { getBranch: () => entries.slice() } });
  const event = { toolName: 'subagent', isError: false, input: { action: 'get_result', runId },
    details: { convId: runId, streaming: false, state: 'done', output: paperQueryResult(f.sourceId, [f.claimId]) }, content: [] };
  await restored.get('tool_result')(event);
  await restored.get('tool_result')(event);
  const state = JSON.parse(readFileSync(resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json'), 'utf8'));
  assert.equal(state.paperAgents[0].paperQueries.filter(x => x.runId === runId).length, 1);
  assert.equal(state.paperAgents[0].paperQueries.find(x => x.runId === runId).status, 'completed');
  restored.get('session_tree')({}, { sessionManager: { getBranch: () => [] } });
  assert.equal(typeof restored.get('session_tree'), 'function');
});

test('explicit inference premises bind different Claims without copying evidence and render their full source union', async (t) => {
  const f = await fixture(t);
  const other = await call('bioproblem_create_claim', { problemId: f.problemId, text: 'Second factual premise' });
  const { evidence } = await call('bioproblem_record_evidence', { problemId: f.problemId, claimId: other.claimId,
    claimText: 'Second factual premise', evidenceText: 'Second observed source result', sourceType: 'paper', sourceId: f.sourceId,
    locator: 'Figure 4b', proposedStance: 'supports' });
  await f.query([other.claimId]);
  const target = await call('bioproblem_create_claim', { problemId: f.problemId, text: 'Inference target' });
  const statements = [{ claimId: target.claimId, text: 'A bounded inference using two separate observations.', use: 'inference', premises: [
    { claimId: f.claimId, text: 'First observed result', evidenceIds: [f.evidenceId] },
    { claimId: other.claimId, text: 'Second observed result', evidenceIds: [evidence.evidenceId] },
  ] }];
  const input = { problemId: f.problemId, contextVersion: 1, statements };
  const review = { statement: statements[0], initialText: statements[0].text,
    sourceChecks: [f.evidenceId, evidence.evidenceId].map(sourceRecordId => ({ sourceRecordId,
      observation: 'Synthetic observation', comparator: 'Synthetic comparator', readout: 'Synthetic readout',
      statisticalMeaning: 'No scientific validation', scope: 'Synthetic scope', verdict: 'boundary', reason: 'Structural test' })),
    revisionReason: 'Synthetic retained text', recheckedText: statements[0].text, recheckReason: 'Synthetic recheck', limitations: ['Synthetic'] };
  const onePassInput = { ...input, statements: [{ ...statements[0], review: {
    rationale: 'The two observations are bound to separate Claims and support this bounded synthesis.',
    sourceChecks: review.sourceChecks.map(({ sourceRecordId, observation, verdict }) => ({ sourceRecordId, observation,
      relevance: 'This observation is from the corresponding source and fits its bound premise.', verdict })),
  } }] };
  const out = await call('bioproblem_prepare_reply', { ...onePassInput, detail: 'full' });
  assert.deepEqual(new Set(out.references.map(item => item.sourceRecordId)), new Set([f.evidenceId, evidence.evidenceId]));
  assert.match(out.renderedText, /Figure 4b/);
  assert.equal(out.semanticValidation, false);
  const state = await call('bioproblem_read', { problemId: f.problemId });
  assert.equal(state.evidence.length, 2);
  assert.equal(state.evidence.find(item => item.evidenceId === evidence.evidenceId).claimId, other.claimId);
  await assert.rejects(call('bioproblem_prepare_reply', { ...onePassInput, statements: [{ ...onePassInput.statements[0], use: 'current_support' }] }), /premises.*inference/i);
  await assert.rejects(call('bioproblem_record_explanation_review', { problemId: f.problemId, contextVersion: 1,
    reviews: [{ ...review, sourceChecks: review.sourceChecks.slice(0, 1) }] }), /every bound source/i);
});

test('summary indexes evidence and targeted reads retain original full text', async (t) => {
  const f = await fixture(t);
  const { evidence } = await call('bioproblem_record_evidence', { problemId: f.problemId, claimId: f.claimId,
    claimText: 'Synthetic Claim', evidenceText: 'Detailed observation. '.repeat(350), sourceType: 'paper', sourceId: f.sourceId,
    locator: 'Figure 5', proposedStance: 'unclear', experimentContext: 'Detailed context. '.repeat(80), limitations: ['Detailed limitation. '.repeat(80)] });
  const full = await call('bioproblem_read', { problemId: f.problemId });
  const summary = await call('bioproblem_read', { problemId: f.problemId, view: 'summary' });
  assert.equal(summary.evidence[1].evidenceText, undefined);
  assert.ok(summary.evidence[1].preview.length <= 240);
  assert.equal(summary.evidence[1].locator, 'Figure 5');
  assert.deepEqual(summary.summary, full.summary);
  assert.ok(JSON.stringify(summary).length < JSON.stringify(full).length * 0.5);
  t.diagnostic(`Summary characters: full=${JSON.stringify(full).length}, compact=${JSON.stringify(summary).length}`);
  const selected = await call('bioproblem_read', { problemId: f.problemId, evidenceIds: [evidence.evidenceId] });
  assert.deepEqual(selected.evidence, [full.evidence[1]]);
  assert.equal(selected.toolRuns, undefined);
  await assert.rejects(call('bioproblem_read', { problemId: f.problemId, evidenceIds: ['ev_missing'] }), /Unknown Evidence/);
});

test('unreviewed source applicability is distinct from Claim relevance', async (t) => {
  const f = await fixture(t);
  const out = await check(f, { use: 'inference' });
  assert.doesNotMatch(out.renderedText, /研究问题范围外/);
  assert.match(out.renderedText, /背景适用性未单独确认/);
  assert.doesNotMatch(out.renderedText, /符合当前背景|适用性：适用/);
});

test('explicit premises reject wrong ownership, unknown or superseded records and unqueried paper Claims', async (t) => {
  const f = await fixture(t);
  const target = await call('bioproblem_create_claim', { problemId: f.problemId, text: 'Synthetic inferred target' });
  const premise = { claimId: f.claimId, text: 'Synthetic source fact', evidenceIds: [f.evidenceId] };
  const entry = { claimId: target.claimId, text: 'Synthetic inferred conclusion', use: 'inference', premises: [premise] };
  const input = { problemId: f.problemId, contextVersion: 1, statements: [entry] };
  await recordFixtureReviews(call, input);
  const changed = { ...input, statements: [{ ...entry, premises: [{ ...premise, text: 'Altered factual premise' }] }] };
  await assert.rejects(call('bioproblem_prepare_reply', changed), /source check/i);
  for (const [premises, error] of [
    [[{ ...premise, claimId: target.claimId }], /does not belong/],
    [[{ ...premise, claimId: 'cl_missing' }], /Unknown Claim/],
    [[{ ...premise, evidenceIds: ['ev_missing'] }], /Unknown Evidence/],
    [[{ ...premise, evidenceIds: [] }], /source binding/],
    [[{ ...premise, text: '' }], /factual text/],
    [[], /must not be empty/],
  ]) {
    await assert.rejects(call('bioproblem_prepare_reply', { ...input, statements: [{ ...entry, premises }] }), error);
  }
  const { evidence } = await call('bioproblem_record_evidence', { problemId: f.problemId, claimId: target.claimId,
    claimText: 'Synthetic inferred target', evidenceText: 'Second scoped observation', sourceType: 'paper', sourceId: f.sourceId,
    locator: 'Figure 9', proposedStance: 'unclear' });
  const unqueried = { ...input, statements: [{ ...entry, premises: [{ claimId: target.claimId, text: 'Scoped observation', evidenceIds: [evidence.evidenceId] }] }] };
  await recordFixtureReviews(call, unqueried);
  await assert.rejects(call('bioproblem_prepare_reply', unqueried), /completed.*query/);
  await f.query([target.claimId]);
  await recordFixtureReviews(call, unqueried);
  await call('bioproblem_prepare_reply', unqueried);
  const replacement = await call('bioproblem_record_evidence', { problemId: f.problemId, claimId: f.claimId,
    claimText: 'Synthetic first claim', evidenceText: 'Correction', sourceType: 'paper', sourceId: f.sourceId, locator: 'Figure 1b', proposedStance: 'unclear' });
  await call('bioproblem_supersede_evidence', { problemId: f.problemId, evidenceId: f.evidenceId,
    replacementEvidenceId: replacement.evidence.evidenceId, reason: 'Synthetic correction' });
  await assert.rejects(call('bioproblem_prepare_reply', input), /superseded/);
  await assert.rejects(call('bioproblem_prepare_reply', await recordFixtureReviews(call, input)), /superseded/);
});

test('compact reply keeps the full private receipt and enforces identical settlement and export', async (t) => {
  const f = await fixture(t);
  const input = { problemId: f.problemId, contextVersion: 1, statements: Array.from({ length: 5 }, (_, i) => ({
    claimId: f.claimId, text: `Synthetic statement ${i}. ` + 'Scoped synthetic observation. '.repeat(90), use: 'inference',
    premises: [{ claimId: f.claimId, text: 'Synthetic source observation', evidenceIds: [f.evidenceId] }],
  })) };
  await recordFixtureReviews(call, input);
  const tool = tools.get('bioproblem_prepare_reply');
  const compactResult = await tool.execute('compact-fixture', input);
  const compact = JSON.parse(compactResult.content[0].text);
  const fullResult = await tool.execute('compact-fixture', { ...input, detail: 'full' });
  const full = JSON.parse(fullResult.content[0].text);
  assert.deepEqual(compactResult.details.replyReceipt, full);
  assert.equal(compact.renderedText, full.renderedText);
  assert.equal(compact.stateSha256, full.stateSha256);
  assert.equal(compact.statements, undefined);
  assert.equal(compact.references, undefined);
  assert.equal(compact.referenceCount, 1);
  assert.equal(compact.statementCount, 5);
  assert.ok(compactResult.content[0].text.length < fullResult.content[0].text.length * 0.5);
  t.diagnostic(`Reply characters: full=${fullResult.content[0].text.length}, compact=${compactResult.content[0].text.length}`);
  const event = { toolName: 'bioproblem_prepare_reply', input, isError: false, ...compactResult };
  const boundary = { outcome: 'completed', context: { contextMessages: [{ role: 'assistant', stopReason: 'stop',
    content: [{ type: 'text', text: compact.renderedText }] }] } };
  const ctx = { sessionManager: { getSessionFile: () => 'compact-receipt.jsonl' } };
  await handlers.get('tool_result')({ ...event, details: undefined });
  assert.notEqual(handlers.get('agent_before_settle')(boundary, ctx), undefined, 'A compact body alone is not a full receipt.');
  await assert.rejects(call('bioproblem_export_report', { problemId: f.problemId }), /Prepare.*reply/);
  await handlers.get('tool_result')(event);
  assert.equal(handlers.get('agent_before_settle')(boundary, ctx), undefined);
  const exported = await call('bioproblem_export_report', { problemId: f.problemId });
  const report = readFileSync(exported.reportPath, 'utf8');
  for (const item of full.statements) assert.ok(report.includes(item.renderedText));
  for (const item of full.references) assert.ok(report.includes(item.text));
  writeFileSync(resolve(f.resourceDir, 'SKILL.md'), 'Synthetic source changed after prepare');
  assert.notEqual(handlers.get('agent_before_settle')(boundary, ctx), undefined);
  await assert.rejects(call('bioproblem_export_report', { problemId: f.problemId }), /source capabilities changed/);
});

test('explicit method premises enforce saved ownership and output hashes in preparation, settlement and export', async (t) => {
  const f = await methodFixture(t);
  const { claimId } = await call('bioproblem_create_claim', { problemId: f.problemId, text: 'Method inference target' });
  const statement = { claimId, text: 'Synthetic method inference', use: 'inference',
    premises: [{ claimId: f.claimId, text: 'Synthetic method result', toolRunIds: [f.runId] }] };
  const input = { problemId: f.problemId, contextVersion: 1, statements: [statement] };
  const bad = { ...input, statements: [{ ...statement, premises: [{ ...statement.premises[0], claimId }] }] };
  await assert.rejects(call('bioproblem_prepare_reply', bad), /not linked to this Claim/);
  await recordFixtureReviews(call, input);
  const output = await tools.get('bioproblem_prepare_reply').execute('method-premise', input);
  await handlers.get('tool_result')({ toolName: 'bioproblem_prepare_reply', input, isError: false, ...output });
  const boundary = { outcome: 'completed', context: { contextMessages: [{ role: 'assistant', stopReason: 'stop',
    content: [{ type: 'text', text: JSON.parse(output.content[0].text).renderedText }] }] } };
  const ctx = { sessionManager: { getSessionFile: () => 'method-premise.jsonl' } };
  assert.equal(handlers.get('agent_before_settle')(boundary, ctx), undefined);
  await call('bioproblem_export_report', { problemId: f.problemId });
  writeFileSync(f.path, 'gene,score\nSTAT1,8\n');
  assert.notEqual(handlers.get('agent_before_settle')(boundary, ctx), undefined);
  await assert.rejects(call('bioproblem_export_report', { problemId: f.problemId }), /integrity/);
  await assert.rejects(call('bioproblem_prepare_reply', input), /integrity/);
  const statePath = resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  delete state.toolRuns.find(run => run.toolRunId === f.runId).claimIds;
  writeFileSync(statePath, JSON.stringify(state));
  await assert.rejects(call('bioproblem_prepare_reply', input), /saved Claim link/);
});

test('registration requires structural source indexing for every new or changed evidence resource', async (t) => {
  const f = await fixture(t);
  const statePath = resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json');
  let state = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(state.paperAgents[0].evidenceResourceAssurance, 'structurally_verified');
  assert.doesNotMatch((await check(f, {})).renderedText, /结构索引已核验/);
  const manifestPath = resolve(root, '.bioproblem/paper-agents', f.paperAgentId, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.evidenceResource = { path: manifest.evidenceResource.path.replace('source-index.json', 'SKILL.md'),
    status: 'reviewed', sha256: createHash('sha256').update(readFileSync(resolve(f.resourceDir, 'SKILL.md'))).digest('hex') };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await assert.rejects(call('bioproblem_register_paper_agent', { problemId: f.problemId, paperAgentId: f.paperAgentId }), /source_indexed/);
  state = JSON.parse(readFileSync(statePath, 'utf8'));
  state.paperAgents = [];
  writeFileSync(statePath, JSON.stringify(state));
  await assert.rejects(call('bioproblem_register_paper_agent', { problemId: f.problemId, paperAgentId: f.paperAgentId }), /source_indexed/);
});

test('unchanged previously registered legacy resources remain usable and visibly legacy, with current query required', async (t) => {
  const f = await fixture(t);
  const manifestPath = resolve(root, '.bioproblem/paper-agents', f.paperAgentId, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.evidenceResource = { path: manifest.evidenceResource.path.replace('source-index.json', 'SKILL.md'), status: 'reviewed',
    sha256: createHash('sha256').update(readFileSync(resolve(f.resourceDir, 'SKILL.md'))).digest('hex') };
  const bytes = JSON.stringify(manifest);
  writeFileSync(manifestPath, bytes);
  const statePath = resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  state.paperAgents[0].manifestSha256 = createHash('sha256').update(bytes).digest('hex');
  delete state.paperAgents[0].evidenceResourceAssurance;
  state.paperAgents[0].paperQueries = [];
  writeFileSync(statePath, JSON.stringify(state));
  assert.equal((await call('bioproblem_read', { problemId: f.problemId, view: 'summary' })).paperAgents[0].evidenceResourceAssurance, 'legacy_review_declared');
  assert.equal((await call('bioproblem_register_paper_agent', { problemId: f.problemId, paperAgentId: f.paperAgentId })).evidenceResourceAssurance, 'legacy_review_declared');
  await assert.rejects(check(f, {}), /completed.*query/);
  await f.query();
  assert.match((await check(f, {})).renderedText, /历史资源/);
  assert.doesNotMatch((await check(f, {})).renderedText, /不代表科学结论已验证/);
});


test('current CLI async launch and bg_wait persist a scoped paper query exactly once', async (t) => {
  const f = await fixture(t);
  const statePath = resolve(root, '.bioproblem/workspaces', f.problemId, 'problem.json');
  const clear = JSON.parse(readFileSync(statePath, 'utf8')); clear.paperAgents[0].paperQueries = []; writeFileSync(statePath, JSON.stringify(clear));
  const runId = randomUUID();
  await handlers.get('tool_result')({ toolName: 'subagent', input: { agent: 'paper-agent', async: true,
    task: `MODE: query\nProblem: ${f.problemId}\nPackage: ${f.resourceDir.replaceAll('\\','/')}\nClaims: ${f.claimId}` },
    details: { runId, asyncId: runId, results: [] }, content: [], isError: false });
  const outputPath = resolve(f.resourceDir, 'native-output.md'); writeFileSync(outputPath, paperQueryResult(f.sourceId, [f.claimId]));
  const event = { toolName: 'bg_wait', input: { all: true }, details: { completions: [{ runId, state: 'complete', success: true,
    results: [{ agent: 'paper-agent', success: true, artifactPaths: { outputPath } }] }] }, content: [], isError: false };
  await assert.rejects(check(f, { use: 'source_boundary' }), /completed.*query/);
  const observed = await handlers.get('tool_result')(event); await handlers.get('tool_result')(event);
  assert.match(observed.content.at(-1).text, /already recorded as completed/);
  assert.equal(JSON.parse(readFileSync(statePath,'utf8')).paperAgents[0].paperQueries.length,1);
  assert.equal((await check(f)).references.length,1);
});

test('native completion without a wait tool is reconciled from its observed terminal artifact', async (t) => {
  const f = await fixture(t); const path = resolve(root,'.bioproblem/workspaces',f.problemId,'problem.json');
  const state = JSON.parse(readFileSync(path,'utf8'));state.paperAgents[0].paperQueries=[];writeFileSync(path,JSON.stringify(state));
  const runId=randomUUID();const asyncDir=resolve(f.resourceDir,'native-status');mkdirSync(asyncDir);
  writeFileSync(resolve(f.resourceDir,`${runId}_paper-agent_output.md`),paperQueryResult(f.sourceId,[f.claimId]));
  await handlers.get('tool_result')({toolName:'subagent',input:{agent:'paper-agent',async:true,
    task:`MODE: query\nProblem: ${f.problemId}\nPackage: ${f.resourceDir.replaceAll('\\','/')}\nClaims: ${f.claimId}`},
    details:{runId,asyncDir,results:[]},content:[],isError:false});
  const status={runId,state:'complete',processTerminal:{state:'observed'},artifactsDir:f.resourceDir,steps:[{agent:'paper-agent',exitCode:0}]};
  writeFileSync(resolve(asyncDir,'status.json'),JSON.stringify({...status,processTerminal:{state:'pending'}}));
  await assert.rejects(check(f),/completed.*query/);
  writeFileSync(resolve(asyncDir,'status.json'),JSON.stringify(status));
  // Observing the already-executed query changes bookkeeping, not the reviewed sources.
  assert.equal((await check(f)).references.length,1);
});

test('gap free text cannot smuggle a positive scientific answer into the rendered reply', async (t) => {
  const f=await fixture(t);
  const out=await check(f,{use:'evidence_gap',evidenceIds:[],text:'No evidence yet. The treatment definitely causes apoptosis.'});
  assert.doesNotMatch(out.renderedText,/definitely causes apoptosis/);
  assert.match(out.renderedText,/现有材料尚不足以判断/);
  assert.doesNotMatch(out.renderedText,/来源与定位/);
});
