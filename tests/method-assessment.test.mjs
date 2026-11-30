import assert from 'node:assert/strict';
import test from 'node:test';
import { validateMethodAssessment, methodPreparationStatus } from '../src/bioproblem/method_assessment.ts';
const base=()=>({assessmentStatus:'complete',checkedSources:['methods','availability','supplements','implementation'].map(kind=>({kind,source:'synthetic:source',locator:'Source inventory',status:'inspected',observation:'Synthetic inspected scope'})),operations:[],summary:'No computational operation in inspected fixture'});
test('complete wet-lab-only assessment does not require fabricating a method',()=>assert.doesNotThrow(()=>validateMethodAssessment(base())));
test('uninspected or inaccessible sources cannot become complete/unavailable',()=>{
 const a=base();a.checkedSources[1].status='not_checked';assert.throws(()=>validateMethodAssessment(a),/Complete assessment/);
 a.assessmentStatus='partial';a.operations=[{name:'Unfinished discovery',decision:'defer',sourceEntrypoint:'Unknown until access restored',inputsAndExamples:'Unknown',reason:'Availability statement inaccessible',laterTrigger:'Restore source access'}];
 assert.doesNotThrow(()=>validateMethodAssessment(a));a.operations[0].decision='unavailable';assert.throws(()=>validateMethodAssessment(a),/Partial assessment/);
});
test('declared build/reuse must identify a tool and cannot count as validated readiness',()=>{
 const a=base();a.operations=[{name:'Analysis',decision:'build_now',sourceEntrypoint:'source.py:run',inputsAndExamples:'Public example.csv',reason:'Useful candidate',laterTrigger:'Validation complete'}];
 assert.throws(()=>validateMethodAssessment(a),/toolName/);a.operations[0].toolName='analyze';validateMethodAssessment(a);
 const agent={paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash',executableMethodStatus:'not_provided'};
 const assessment={...a,paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash',contextVersion:1};
 const state={contextVersion:1,paperAgents:[agent],methodAssessments:[assessment]};
 assert.equal(methodPreparationStatus(state).status,'method_build_pending');
 agent.executableMethodStatus='validated';agent.methodToolNames=['other'];assert.equal(methodPreparationStatus(state).pendingTools.length,1);
 agent.methodToolNames=['analyze'];assert.equal(methodPreparationStatus(state).status,'assessments_recorded');
});
test('new paper, manifest or background requires a current assessment, not inherited conclusions',()=>{
 const state={contextVersion:1,paperAgents:[{paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash'}],methodAssessments:[]};
 assert.equal(methodPreparationStatus(state).status,'assessment_missing');
 state.methodAssessments.push({...base(),paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash',contextVersion:1});
 assert.equal(methodPreparationStatus(state).status,'assessments_recorded');
 state.contextVersion=2;assert.equal(methodPreparationStatus(state).status,'assessment_missing');state.contextVersion=1;
 state.paperAgents[0].manifestSha256='changed';assert.equal(methodPreparationStatus(state).status,'assessment_missing');
});
test('deferred assessment is visible as a gap, without forced execution or a method count quota',()=>{
 const a=base();a.operations=[{name:'Candidate',decision:'defer',sourceEntrypoint:'Await source access',inputsAndExamples:'Unknown',reason:'Source blocked',laterTrigger:'Access restored'}];a.assessmentStatus='partial';
 validateMethodAssessment(a);
 const state={contextVersion:1,paperAgents:[{paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash'}],methodAssessments:[{...a,paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash',contextVersion:1}]};
 assert.equal(methodPreparationStatus(state).status,'recorded_with_gaps');assert.equal(methodPreparationStatus(state).pendingTools.length,0);
});
test('one unfinished branch does not hide another feasible reusable operation',()=>{
 const a=base();a.assessmentStatus='partial';a.checkedSources[2].status='inaccessible';
 a.operations=[{name:'Known operation',decision:'reuse',toolName:'analyze',sourceEntrypoint:'source.py:run',inputsAndExamples:'Public example',reason:'Known validated implementation',laterTrigger:'Current analysis'},
  {name:'Supplement discovery',decision:'defer',sourceEntrypoint:'Supplement unavailable',inputsAndExamples:'Unknown',reason:'Access blocked',laterTrigger:'Restore access'}];
 assert.doesNotThrow(()=>validateMethodAssessment(a));
 const state={contextVersion:1,paperAgents:[{paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash',executableMethodStatus:'validated',methodToolNames:['analyze']}],methodAssessments:[{...a,paperAgentId:'paper',paperId:'PMID:1',manifestSha256:'hash',contextVersion:1}]};
 assert.equal(methodPreparationStatus(state).status,'recorded_with_gaps');assert.equal(methodPreparationStatus(state).pendingTools.length,0);
});
