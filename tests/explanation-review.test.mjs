import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { validateExplanationReview, statementFingerprint, reviewSourceFingerprint } from '../src/bioproblem/explanation_review.ts';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import bioproblemExtension from '../src/bioproblem/extension.ts';
const review = () => ({ statement: { claimId: 'claim', text: 'No effect was detected in this assay; association remains unresolved.', use: 'inference', evidenceIds: ['source'] },
  initialText: 'The gene is unrelated.', sourceChecks: [{ sourceRecordId: 'source', observation: 'Assay effect not detected', comparator: 'Edited versus control', readout: 'Endogenous expression', statisticalMeaning: 'Failure to reject does not establish equivalence', scope: 'This assay and condition', verdict: 'boundary', reason: 'Null result has bounded scope' }],
  revisionReason: 'Remove unsupported exclusion of association', recheckedText: 'No effect was detected in this assay; association remains unresolved.', recheckReason: 'Final conclusion preserves the detection/power limitation', limitations: ['Power is unknown'] });
test('five-step review rejects an unresolved contradiction or an unchecked revision', () => {
  const input = review(); validateExplanationReview(input);
  assert.throws(() => validateExplanationReview({ ...input, recheckedText: input.initialText }), /exact revised/);
  input.sourceChecks[0].verdict = 'contradicts';
  assert.throws(() => validateExplanationReview(input), /contradiction/);
});
test('review must cover all sources and scientific interpretation axes', () => {
  const input = review(); input.statement.toolRunIds = ['run'];
  assert.throws(() => validateExplanationReview(input), /missing: run/);
  const duplicate = review(); duplicate.sourceChecks.push({ ...duplicate.sourceChecks[0] });
  assert.throws(() => validateExplanationReview(duplicate), /duplicates: source/);
  const blank = review(); blank.sourceChecks[0].readout = '';
  assert.throws(() => validateExplanationReview(blank), /readout/);
});
test('review cannot be reused for altered interpretation, sources or background', () => {
  const input = review();
  assert.notEqual(statementFingerprint(input.statement), statementFingerprint({ ...input.statement, text: input.initialText }));
  const a = { contextVersion: 1, evidence: [{ field: 'n_total_de_genes', value: 59 }] };
  assert.notEqual(reviewSourceFingerprint(a), reviewSourceFingerprint({ ...a, contextVersion: 2 }));
  assert.notEqual(reviewSourceFingerprint(a), reviewSourceFingerprint({ ...a, evidence: [{ field: 'n_downstream', value: 58 }] }));
});

test('premise fingerprints cover Claim, factual text and sources while legacy fingerprints stay unchanged', () => {
  const statement = review().statement;
  const legacy = createHash('sha256').update(JSON.stringify({ claimId: statement.claimId, text: statement.text,
    use: statement.use, evidenceIds: ['source'], toolRunIds: [] })).digest('hex');
  assert.equal(statementFingerprint(statement), legacy);
  const premise = { claimId: 'premise-claim', text: 'Bounded observed fact', evidenceIds: ['premise-source'], toolRunIds: ['premise-run'] };
  const explicit = { ...statement, premises: [premise] };
  for (const change of [{ claimId: 'other' }, { text: 'Changed fact' }, { evidenceIds: ['other'] }, { toolRunIds: ['other'] }]) {
    assert.notEqual(statementFingerprint(explicit), statementFingerprint({ ...explicit, premises: [{ ...premise, ...change }] }));
  }
  assert.notEqual(statementFingerprint(statement), statementFingerprint(explicit));
});

test('query completion bookkeeping preserves source reviews while changed publications invalidate them', () => {
  const state = { contextVersion: 1, paperAgents: [{ paperAgentId: 'agent', manifestSha256: 'original', paperQueries: [] }] };
  const completed = structuredClone(state);
  completed.paperAgents[0].paperQueries.push({ runId: 'query', status: 'completed' });
  assert.equal(reviewSourceFingerprint(state), reviewSourceFingerprint(completed));
  completed.paperAgents[0].manifestSha256 = 'changed';
  assert.notEqual(reviewSourceFingerprint(state), reviewSourceFingerprint(completed));
});

test('new replies carry one-pass source checks and require a fresh check after source changes', async (t) => {
  const tools = new Map(); bioproblemExtension({ registerTool: tool => tools.set(tool.name, tool), on: () => {}, appendEntry: () => {} });
  const call = async (name, args) => JSON.parse((await tools.get(name).execute('review-fixture', args)).content[0].text);
  const { problemId } = await call('bioproblem_create', { question: 'Synthetic source review fixture' });
  t.after(() => rmSync(resolve(import.meta.dirname, '../.bioproblem/workspaces', problemId), { recursive: true, force: true }));
  const { claimId } = await call('bioproblem_create_claim', { problemId, text: 'Synthetic assay scope' });
  const evidenceArgs = { problemId, claimId, claimText: 'Synthetic assay scope', evidenceText: 'No measured effect in this assay',
    sourceType: 'database', sourceId: 'synthetic:review-fixture', locator: 'Record 1', proposedStance: 'unclear' };
  const { evidence } = await call('bioproblem_record_evidence', evidenceArgs);
  const item = review(); item.statement.claimId = claimId; item.statement.use = 'source_boundary'; item.statement.evidenceIds = [evidence.evidenceId]; item.sourceChecks[0].sourceRecordId = evidence.evidenceId;
  const reply = { problemId, contextVersion: 1, statements: [{ ...item.statement, review: {
    rationale: 'The source is bounded to the recorded assay and does not establish a broader relationship.',
    sourceChecks: [{ sourceRecordId: evidence.evidenceId, observation: 'No measured effect in the recorded assay.',
      relevance: 'The comparator and readout match this Claim, within this assay only.', verdict: 'boundary' }],
  } }] };
  const noInlineReview = { ...reply, statements: [{ ...reply.statements[0], review: undefined }] };
  await assert.rejects(call('bioproblem_prepare_reply', noInlineReview), /source check/i);
  await call('bioproblem_record_explanation_review', { problemId, contextVersion: 1, reviews: [item] });
  await assert.rejects(call('bioproblem_prepare_reply', noInlineReview), /source check/i);
  const prepared = await call('bioproblem_prepare_reply', reply);
  assert.equal(prepared.semanticValidation, false);
  assert.doesNotMatch(prepared.renderedText, /sourceChecks|rationale|limitation/i);
  await call('bioproblem_record_evidence', { ...evidenceArgs, evidenceText: 'New source requires recheck' });
  const staleReply = { ...reply, statements: [{ ...reply.statements[0], review: undefined }] };
  await assert.rejects(call('bioproblem_prepare_reply', staleReply), /source check/i);
});
