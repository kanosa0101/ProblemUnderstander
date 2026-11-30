import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import bioproblemExtension from '../src/bioproblem/extension.ts';
import { recordFixtureReviews } from './helpers/reviewed-reply.mjs';
import { validateDeliveryCoverage } from '../src/bioproblem/delivery_contract.ts';

test('delivery coverage references actual final statements and preserves explicit incomplete delivery', async t => {
  const tools = new Map();
  bioproblemExtension({ registerTool: x => tools.set(x.name, x), on: () => {}, appendEntry: () => {} });
  const call = (name, params) => tools.get(name).execute('synthetic', params);
  const created = await call('bioproblem_create', { question: 'Synthetic delivery coverage fixture', contextFacts: [] });
  const problemId = created.details.problemId;
  assert.match(problemId, /^bp_[a-f0-9]{32}$/);
  t.after(() => rmSync(resolve(import.meta.dirname, '../.bioproblem/workspaces', problemId), { recursive: true, force: true }));
  const claim = await call('bioproblem_create_claim', { problemId, text: '当前收集的材料尚未确立以下命题：Provide the synthetic output' });
  const statements = [{ claimId: claim.details.claimId, text: 'The requested synthetic output remains unavailable.', use: 'evidence_gap' }];
  const input = { problemId, contextVersion: 1, statements };
  await recordFixtureReviews(call, input);
  const deliveryReview = [{ request: 'Provide the synthetic output', status: 'blocked', statementIndexes: [0], reason: 'No synthetic output was produced.' }];
  const response = await call('bioproblem_prepare_reply', { ...input, detail: 'full', deliveryReview });
  const receipt = JSON.parse(response.content[0].text);
  assert.deepEqual(receipt.deliveryReview, deliveryReview);
  assert.equal(receipt.semanticValidation, false);
  await assert.rejects(call('bioproblem_prepare_reply', { ...input, deliveryReview: [{ ...deliveryReview[0], statementIndexes: [1] }] }), /existing final statement indexes/);
});

test('atomic delivery cannot replace two requested intersections with only their union', () => {
  const contract = { items: [{ id: 'left' }, { id: 'right' }, { id: 'union' }] };
  const statements = [{ text: 'The union contains 7 synthetic members.' }];
  const union = { deliverableId: 'union', status: 'answered', statementIndexes: [0], responseExcerpt: '7 synthetic members' };
  assert.throws(() => validateDeliveryCoverage(contract, [union], statements), /every atomic item/);
  assert.throws(() => validateDeliveryCoverage(contract, [union, union, union], statements), /every atomic item/);
  const complete = ['left', 'right', 'union'].map((id, index) => ({ deliverableId: id, status: 'answered', statementIndexes: [index],
    responseExcerpt: ['Left intersection: 4.', 'Right intersection: 5.', 'Union: 7.'][index] }));
  const full = complete.map(item => ({ text: item.responseExcerpt, use: 'method_result' }));
  assert.doesNotThrow(() => validateDeliveryCoverage(contract, complete, full));
  assert.throws(() => validateDeliveryCoverage(contract, complete, statements), /exact responseExcerpt/);
  const blocked = structuredClone(complete); blocked[1].status = 'blocked'; blocked[1].responseExcerpt = 'Right intersection unavailable.';
  full[1].text = blocked[1].responseExcerpt;
  assert.doesNotThrow(() => validateDeliveryCoverage(contract, blocked, full));
});

test('delivery declaration is input-bound, immutable and enforced by the actual reply tool', async t => {
  const tools = new Map(), handlers = new Map(), entries = [];
  bioproblemExtension({ registerTool: x => tools.set(x.name, x), on: (name, fn) => handlers.set(name, fn),
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }) });
  const call = (name, params) => tools.get(name).execute('synthetic', params);
  const request = 'Synthetic test input: report left intersection, right intersection and union.';
  handlers.get('input')({ source: 'rpc', text: request });
  handlers.get('before_agent_start')({ prompt: request, systemPrompt: 'Synthetic fixture' });
  const created = await call('bioproblem_create', { question: request }); const problemId = created.details.problemId;
  t.after(() => rmSync(resolve(import.meta.dirname, '../.bioproblem/workspaces', problemId), { recursive: true, force: true }));
  const items = ['left intersection', 'right intersection', 'union'].map((requestQuote, i) => ({ id: `item${i}`, requestQuote }));
  await assert.rejects(call('bioproblem_set_delivery_contract', { problemId, items: [{ id: 'foreign', requestQuote: 'private answer' }] }), /current input/);
  await call('bioproblem_set_delivery_contract', { problemId, items });
  await assert.rejects(call('bioproblem_set_delivery_contract', { problemId, items: items.slice(0, 1) }), /already frozen/);
  const claim = await call('bioproblem_create_claim', { problemId, text: 'Synthetic missing output' });
  const input = { problemId, contextVersion: 1, statements: [{ claimId: claim.details.claimId,
    text: '当前收集的材料尚未确立以下命题：Provide the synthetic output', use: 'evidence_gap' }] };
  await recordFixtureReviews(call, input);
  await assert.rejects(call('bioproblem_prepare_reply', input), /every atomic item/);
  const deliveryReview = items.map(item => ({ deliverableId: item.id, request: item.requestQuote, status: 'blocked',
    statementIndexes: [0], responseExcerpt: 'Synthetic missing output', reason: 'Synthetic result unavailable.' }));
  const response = await call('bioproblem_prepare_reply', { ...input, deliveryReview });
  assert.equal(response.details.replyReceipt.deliveryReview.length, 3);
  handlers.get('session_start')({}, { sessionManager: { getBranch: () => entries } });
  await call('bioproblem_set_delivery_contract', { problemId, items });
  await assert.rejects(call('bioproblem_prepare_reply', input), /every atomic item/, 'restoring the ledger must not drop the contract');
});
