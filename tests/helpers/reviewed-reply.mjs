// Synthetic test fixture only: exercise review lifecycle without asserting scientific accuracy.
import { statementSourceIds } from '../../src/bioproblem/explanation_review.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { methodPreparationStatus } from '../../src/bioproblem/method_assessment.ts';
export async function recordFixtureMethodAssessments(call, problemId, contextVersion) {
  // Do not reconcile async results as a side effect of arranging this fixture.
  const state=JSON.parse(readFileSync(resolve(import.meta.dirname,'../../.bioproblem/workspaces',problemId,'problem.json'),'utf8'));
  for(const paperAgentId of methodPreparationStatus(state).missingPaperAgentIds){
    await call('bioproblem_record_method_assessment',{problemId,paperAgentId,contextVersion,assessment:{
      assessmentStatus:'complete',checkedSources:['methods','availability','supplements','implementation'].map(kind=>({kind,
        source:'synthetic:structural-fixture',locator:'Fixture source inventory',status:'inspected',observation:'Synthetic only; no scientific method assertion'})),
      operations:[],summary:'Synthetic resource-only fixture; not a scientific assessment.'}});
  }
}
export async function recordFixtureReviews(call, input) {
  await recordFixtureMethodAssessments(call,input.problemId,input.contextVersion);
  input.statements = input.statements.map(statement => ({ ...statement, review: { rationale: 'Synthetic fixture source mapping only; no scientific validation.',
    sourceChecks: [...new Set(Object.values(statementSourceIds(statement)).flat())].map(sourceRecordId => ({
      sourceRecordId, observation: 'Synthetic fixture observation with its recorded comparator and readout.',
      relevance: 'Synthetic scope matches only the structural test fixture.', verdict: 'boundary' })),
  } }));
  return input;
}
