import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import bioproblemExtension from '../src/bioproblem/extension.ts';
import { isExplicitContextChange } from '../src/bioproblem/context_change.ts';

test('explicit condition/model changes are distinguished from ordinary comparisons', () => {
  for (const text of ['现在将刺激条件改为IFNγ 24h。', '现在研究对象改为另一细胞模型。',
    '现在改用另一种组织。', 'Switch the cell model to a different cell line.']) assert.equal(isExplicitContextChange(text), true, text);
  for (const text of ['比较WT和KO的差别。', '现在分析不同模型的共同点。', 'Explain why context changes matter.']) assert.equal(isExplicitContextChange(text), false, text);
});

test('explicit change requires a real version update, persists across session restoration, and keeps input provenance', async t => {
  const tools = new Map(), handlers = new Map(), entries = [];
  bioproblemExtension({ registerTool: x => tools.set(x.name, x), on: (name, fn) => handlers.set(name, fn),
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }) });
  const created = await tools.get('bioproblem_create').execute('synthetic', { question: 'Synthetic context transition', entities: [], contextFacts: [] });
  const id = created.details.problemId;
  const directory = resolve(import.meta.dirname, '../.bioproblem/workspaces', id);
  assert.match(id, /^bp_[a-f0-9]{32}$/);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  handlers.get('input')({ text: `synthetic test: ${id} 现在将刺激条件改为另一条件。`, source: 'rpc' });
  handlers.get('before_agent_start')({ systemPrompt: 'Synthetic base prompt' });
  const event = { toolName: 'bioproblem_prepare_reply', input: { problemId: id } };
  assert.equal(handlers.get('tool_call')(event).block, true);
  const settlement = handlers.get('agent_before_settle')({ outcome: 'completed', context: { contextMessages: [] } },
    { sessionManager: { getSessionFile: () => 'synthetic-session.jsonl' } });
  assert.equal(settlement.continue, true);
  assert.match(settlement.entries[0].content, /bioproblem_update_context/);
  handlers.get('session_start')({}, { sessionManager: { getBranch: () => entries } });
  assert.equal(handlers.get('tool_call')(event).block, true);
  await assert.rejects(tools.get('bioproblem_prepare_reply').execute('synthetic', { problemId: id }), /background change/);
  await tools.get('bioproblem_update_context').execute('synthetic', {
    problemId: id, facts: [{ key: 'stimulus', value: 'New synthetic condition', source: 'user' }],
  });
  assert.equal(handlers.get('tool_call')(event)?.block, undefined);
  const state = JSON.parse(readFileSync(resolve(directory, 'problem.json'), 'utf8'));
  assert.equal(state.contextVersion, 2);
  assert.equal(state.contextHistory.at(-1).facts[0].source, 'synthetic_test');
  assert.equal(state.contextFacts[0].inputOrigin.inputSource, 'rpc');
  handlers.get('session_tree')({}, { sessionManager: { getBranch: () => entries } });
  assert.equal(handlers.get('tool_call')(event)?.block, undefined);
});
