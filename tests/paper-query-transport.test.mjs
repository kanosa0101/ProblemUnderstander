import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { paperQueryCompletions, nativePaperQueryStatus, nativeWorkflowPaperQueries } from '../src/bioproblem/paper_query_transport.ts';
import { validatePaperQueryResult } from '../src/bioproblem/extension.ts';
import { discoverAgents } from '../node_modules/pi-subagents/src/agents/agents.js';
import { createStructuredOutputRuntime, createStructuredOutputFileCapture, readStructuredOutput, cleanupStructuredOutputRuntime, validateStructuredOutputValue } from '../node_modules/pi-subagents/src/runs/shared/structured-output.js';
const root=resolve(import.meta.dirname,'..');

test('workflow children require native lineage, real role and actual child input before completion is read', t => {
 const base=mkdtempSync(resolve(tmpdir(),'problem-understander-workflow-'));t.after(()=>rmSync(base,{recursive:true,force:true}));
 const parentDir=resolve(base,'workflow'),childDir=resolve(base,'child'),tree=resolve(base,'parent');
 for(const dir of [parentDir,childDir,tree])mkdirSync(dir);
 const session=resolve(tree,'child.jsonl'),prompt='Task: BIOPROBLEM_INTERNAL_SUBTASK: paper-agent\nMODE: query\nSynthetic task';
 writeFileSync(session,JSON.stringify({type:'message',message:{role:'user',content:[{type:'text',text:prompt}]}})+'\n');
 const parent={runId:'workflow',mode:'workflow',cwd:base,sessionId:resolve(base,'parent.jsonl'),
  workflow:{args:{fake:'Not an executed task'}},steps:[{agent:'paper-agent',runId:'child',parentWorkflowRunId:'workflow',sessionFile:session}]};
 const output=resolve(childDir,'output.json');writeFileSync(output,'{"observed":true}');
 const child={runId:'child',parentWorkflowRunId:'workflow',mode:'single',cwd:base,sessionId:parent.sessionId,state:'complete',artifactsDir:childDir,
  processTerminal:{state:'observed',runId:'child'},steps:[{agent:'paper-agent',sessionFile:session,structuredOutputPath:output,exitCode:0}]};
 const save=()=>{writeFileSync(resolve(parentDir,'status.json'),JSON.stringify(parent));writeFileSync(resolve(childDir,'status.json'),JSON.stringify(child));};save();
 assert.deepEqual(nativeWorkflowPaperQueries(parentDir,'workflow',base),[{runId:'child',asyncDir:childDir,prompt}]);
 assert.equal(paperQueryCompletions(nativePaperQueryStatus(childDir,'child'),root)[0].output,'{"observed":true}');
 assert.deepEqual(nativeWorkflowPaperQueries(parentDir,'workflow',root),[]);
 child.parentWorkflowRunId='different';save();assert.deepEqual(nativeWorkflowPaperQueries(parentDir,'workflow',base),[]);
 child.parentWorkflowRunId='workflow';child.steps[0].agent='other-role';save();assert.deepEqual(nativeWorkflowPaperQueries(parentDir,'workflow',base),[]);
 child.steps[0].agent='paper-agent';child.steps[0].sessionFile=resolve(base,'foreign.jsonl');save();assert.deepEqual(nativeWorkflowPaperQueries(parentDir,'workflow',base),[]);
});

test('native pending lifecycle status is not a completed query',()=>{
 assert.deepEqual(paperQueryCompletions({lifecycleStatus:{runId:'pending',state:'complete',processTerminal:{state:'pending'},steps:[{}]}},root),[]);
});
test('native failed and canceled outputs cannot authorize a result',()=>{
 for(const state of ['failed','canceled'])assert.equal(paperQueryCompletions({runId:'r',state,output:'{}'},root)[0].failed,true);
 assert.equal(paperQueryCompletions({completions:[{runId:'r',state:'complete',success:false,results:[{output:'{}'}]}]},root)[0].failed,true);
});
test('a nonzero native exit code is a failure despite a complete label',()=>{
 assert.equal(paperQueryCompletions({runId:'r',state:'complete',results:[{exitCode:1,output:'{}'}]},root)[0].failed,true);
});
test('native acceptance rejection is not hidden by process success, for completion and status replay',t=>{
 const parent=resolve(root,'.bioproblem/test-runs');mkdirSync(parent,{recursive:true});
 const dir=mkdtempSync(resolve(parent,'query-acceptance-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const outputPath=resolve(dir,'r_paper-agent_output.md');const metadataPath=resolve(dir,'r_paper-agent_meta.json');
 writeFileSync(outputPath,'{}');writeFileSync(metadataPath,JSON.stringify({runId:'r',acceptance:{status:'rejected',childReportParseError:'Structured acceptance report not found.'}}));
 const completion=paperQueryCompletions({completions:[{runId:'r',state:'complete',success:true,results:[{success:true,artifactPaths:{outputPath,metadataPath}}]}]},root)[0];
 assert.equal(completion.failed,true);assert.equal(completion.acceptanceStatus,'rejected');
 const status=paperQueryCompletions({lifecycleStatus:{runId:'r',state:'complete',artifactsDir:dir,processTerminal:{state:'observed'},steps:[{exitCode:0}]}},root)[0];
 assert.equal(status.failed,true);assert.equal(status.acceptanceStatus,'rejected');
 for(const value of ['none','attested','verified']){
  writeFileSync(metadataPath,JSON.stringify({runId:'r',acceptance:{status:value}}));
  assert.equal(paperQueryCompletions({runId:'r',state:'complete',results:[{artifactPaths:{outputPath,metadataPath}}]},root)[0].failed,false);
 }
 writeFileSync(metadataPath,JSON.stringify({runId:'another-run',acceptance:{status:'verified'}}));
 assert.equal(paperQueryCompletions({runId:'r',state:'complete',results:[{artifactPaths:{outputPath,metadataPath}}]},root)[0].failed,true);
});

test('explicit native acceptance failures remain failures without file artifacts',()=>{
 for(const status of ['rejected','failed','review-required']){
  const result=paperQueryCompletions({runId:'r',state:'complete',success:true,acceptance:{status},output:'{}'},root)[0];
  assert.equal(result.failed,true);assert.equal(result.acceptanceStatus,status);
 }
});

test('path-only native structured output is authorized by its own observed run, never a neighboring run',t=>{
 const base=mkdtempSync(resolve(tmpdir(),'bioproblem-query-path-'));t.after(()=>rmSync(base,{recursive:true,force:true}));
 const run=resolve(base,'run');mkdirSync(run);const output=resolve(run,'output.json');writeFileSync(output,'{"quoted":"Methods says \\"knockdown\\""}');
 const status={runId:'r',state:'complete',processTerminal:{state:'observed',runId:'r'},artifactsDir:run,steps:[{exitCode:0,structuredOutputPath:output}]};
 writeFileSync(resolve(run,'status.json'),JSON.stringify(status));
 assert.equal(paperQueryCompletions({runId:'r',state:'complete',results:[{structuredOutputPath:output}]},root)[0].output,'');
 const result=paperQueryCompletions(nativePaperQueryStatus(run,'r'),root)[0];assert.equal(result.failed,false);assert.equal(JSON.parse(result.output).quoted,'Methods says "knockdown"');
 const outside=resolve(base,'neighbor.json');writeFileSync(outside,'{"private":"not authorized"}');status.steps[0].structuredOutputPath=outside;writeFileSync(resolve(run,'status.json'),JSON.stringify(status));
 assert.equal(paperQueryCompletions(nativePaperQueryStatus(run,'r'),root)[0].failed,true);
 assert.equal(nativePaperQueryStatus(run,'wrong-run'),undefined);
});

test('native structured output survives quoted scientific text without hand-written JSON',async t=>{
 const agent=discoverAgents(root,'project',undefined,{globalNpmRoot:null}).agents.find(a=>a.name==='paper-agent');
 assert.ok(agent.outputSchema);
 const value={paper_id:'PMID:1',claim_ids:['claim'],recorded_evidence_ids:[],evidence_status:'evidence_found',
  claim_results:[{claim_id:'claim',evidence_status:'evidence_found',reason:'Methods says "knockdown"; caption says "knockout".'}],method_review:{status:'not_requested'},tool_runs:[],limitations:[]};
 assert.equal((await validateStructuredOutputValue(agent.outputSchema,value)).status,'valid');
 assert.equal((await validateStructuredOutputValue(agent.outputSchema,{...value,claim_ids:[],claim_results:[]})).status,'valid'); // Standalone build_review has no problem Claims; query scope is checked separately.
 assert.equal((await validateStructuredOutputValue(agent.outputSchema,{...value,claim_results:[{claim_id:'claim',evidence_status:'invented'}]})).status,'invalid');
 const runtime=createStructuredOutputRuntime(agent.outputSchema);t.after(()=>cleanupStructuredOutputRuntime(runtime));
 createStructuredOutputFileCapture(runtime)(value,undefined);
 const captured=await readStructuredOutput(runtime);assert.deepEqual(captured.value,value);
 const result=paperQueryCompletions({runId:'r',state:'complete',results:[{structuredOutput:captured.value,output:'Untrusted prose'}]},root)[0];
 assert.ok(validatePaperQueryResult(result.output,'PMID:1',['claim']));assert.deepEqual(JSON.parse(result.output),value);
 const failed=paperQueryCompletions({runId:'r',state:'complete',structuredOutputError:'Missing structured_output',output:JSON.stringify(value)},root)[0];
 assert.equal(failed.failed,true);
});

