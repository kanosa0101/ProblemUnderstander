import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import extension from '../src/bioproblem/extension.ts';

const root = resolve(import.meta.dirname, '..');
const hash = value => createHash('sha256').update(value).digest('hex');
const tools = new Map();
extension({ registerTool: tool => tools.set(tool.name, tool), on: () => {}, appendEntry: () => {} });
const call = async (name, args) => {
  assert.ok(tools.has(name), `${name} must be provided`);
  return JSON.parse((await tools.get(name).execute('reuse-test', args)).content[0].text);
};

async function fixture(t) {
  const id = `reuse_test_${randomUUID().replaceAll('-', '')}`;
  const resource = `.bioproblem/papers/${id}`;
  const agent = `.bioproblem/paper-agents/${id}`;
  mkdirSync(resolve(root, resource), { recursive: true });
  mkdirSync(resolve(root, agent), { recursive: true });
  const owned = [resource, agent];
  t.after(() => { for (const path of owned) rmSync(resolve(root, path), { recursive: true, force: true }); });
  const text = 'Synthetic source for capability binding tests.\n';
  writeFileSync(resolve(root, resource, 'source.txt'), text);
  writeFileSync(resolve(root, resource, 'paper.md'), text);
  const index = { schemaVersion: 1, format: 'bioproblem-source-index', paperId: id,
    status: 'source_indexed', semanticReview: 'not_performed',
    sources: [{ sourceId: 's001', path: `${resource}/source.txt`, sha256: hash(text), kind: 'text' }],
    artifacts: [{ path: `${resource}/paper.md`, sha256: hash(text) }],
    passages: [{ sourceId: 's001', locator: { type: 'text_lines', value: 'lines 1-1' },
      path: `${resource}/paper.md`, startLine: 1, endLine: 1, textSha256: hash(text.trimEnd()) }] };
  writeFileSync(resolve(root, resource, 'source-index.json'), JSON.stringify(index));
  writeFileSync(resolve(root, agent, 'manifest.json'), JSON.stringify({ paperAgentId: id, paperId: id,
    title: 'Synthetic reuse test', version: '1', evidenceResource: { path: `${resource}/source-index.json`,
      status: 'source_indexed', sha256: hash(JSON.stringify(index)) } }));
  const task = await call('bioproblem_create_paper_agent_build_task', {
    paperAgentId: id, paperId: id, title: 'Synthetic reuse test', paperReference: 'synthetic fixture', capabilities: ['paper_resources'],
  });
  owned.push(`.bioproblem/paper-agent-builds/${task.taskId}`);
  const pass = async stage => call('bioproblem_update_paper_agent_build_stage', { taskId: task.taskId, stage,
    status: 'passed', summary: 'Synthetic fixture only; not scientific validation', artifactPaths: [`${resource}/source-index.json`] });
  const problem = async question => {
    const p = await call('bioproblem_create', { question: `Synthetic test: ${question}` });
    owned.push(`.bioproblem/workspaces/${p.problemId}`);
    return p.problemId;
  };
  return { id, resource, agent, task, pass, problem };
}

test('publish once without a Problem and bind two independent Problems without rebuilding', async t => {
  const f = await fixture(t);
  for (const s of ['source_discovery', 'paper_resource_preparation', 'paper_resource_review']) await f.pass(s);
  const published = await call('bioproblem_publish_paper_agent', { paperAgentId: f.id, buildTaskIds: [f.task.taskId] });
  assert.equal(published.capabilities.paper_resources, true);
  const buildBefore = readFileSync(resolve(root, `.bioproblem/paper-agent-builds/${f.task.taskId}/task.json`), 'utf8');
  const countBefore = readdirSync(resolve(root, '.bioproblem/paper-agent-builds')).length;
  const a = await f.problem('Rest');
  await call('bioproblem_register_paper_agent', { problemId: a, paperAgentId: f.id });
  await call('bioproblem_create_claim', { problemId: a, text: 'A-only hypothesis' });
  const b = await f.problem('Stim48hr');
  const binding = await call('bioproblem_register_paper_agent', { problemId: b, paperAgentId: f.id });
  assert.equal(binding.evidenceResourceStatus, 'ready');
  const state = JSON.parse(readFileSync(resolve(root, `.bioproblem/workspaces/${b}/problem.json`), 'utf8'));
  assert.equal(state.claims.length, 0);
  assert.equal(state.evidence.length, 0);
  assert.equal(state.toolRuns.length, 0);
  assert.equal(state.paperAgents[0].paperQueries?.length ?? 0, 0);
  assert.equal(readdirSync(resolve(root, '.bioproblem/paper-agent-builds')).length, countBefore);
  assert.equal(readFileSync(resolve(root, `.bioproblem/paper-agent-builds/${f.task.taskId}/task.json`), 'utf8'), buildBefore);
  const list = await call('bioproblem_list_paper_agents', { paperId: f.id });
  assert.equal(list.capabilities.length, 1);
  assert.equal(list.capabilities[0].paperAgentId, f.id);
});

test('publication rejects unfinished builds and reuse rejects changed artifacts', async t => {
  const f = await fixture(t);
  await assert.rejects(call('bioproblem_publish_paper_agent', { paperAgentId: f.id, buildTaskIds: [f.task.taskId] }), /passed|ready|complete/i);
  for (const s of ['source_discovery', 'paper_resource_preparation', 'paper_resource_review']) await f.pass(s);
  await call('bioproblem_publish_paper_agent', { paperAgentId: f.id, buildTaskIds: [f.task.taskId] });
  writeFileSync(resolve(root, f.resource, 'source.txt'), 'Changed source');
  const b = await f.problem('new problem must not inherit stale capability');
  await assert.rejects(call('bioproblem_register_paper_agent', { problemId: b, paperAgentId: f.id }), /changed|hash|SHA|ready|verified/i);
  const list = await call('bioproblem_list_paper_agents', { paperId: f.id });
  assert.equal(list.capabilities.length, 0);
});

for (const change of ['manifest', 'build-stage', 'build-artifact']) test(`reuse rejects changed ${change}`, async t => {
  const f = await fixture(t);
  for (const s of ['source_discovery', 'paper_resource_preparation', 'paper_resource_review']) await f.pass(s);
  const proof = resolve(root, f.resource, 'review.json');
  writeFileSync(proof, '{"scope":"structural"}');
  await call('bioproblem_update_paper_agent_build_stage', { taskId: f.task.taskId, stage: 'paper_resource_review',
    status: 'passed', summary: 'Synthetic review artifact', artifactPaths: [`${f.resource}/review.json`] });
  await call('bioproblem_publish_paper_agent', { paperAgentId: f.id, buildTaskIds: [f.task.taskId] });
  if (change === 'manifest') {
    const path = resolve(root, f.agent, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path)); manifest.version = '2'; writeFileSync(path, JSON.stringify(manifest));
  } else if (change === 'build-stage') {
    await call('bioproblem_update_paper_agent_build_stage', { taskId: f.task.taskId, stage: 'paper_resource_review',
      status: 'failed', summary: 'Review withdrawn', artifactPaths: [`${f.resource}/review.json`] });
  } else writeFileSync(proof, '{"scope":"changed"}');
  const b = await f.problem('changed capabilities cannot silently reuse');
  await assert.rejects(call('bioproblem_register_paper_agent', { problemId: b, paperAgentId: f.id }), /changed|verified|ready/i);
  assert.equal((await call('bioproblem_list_paper_agents', { paperId: f.id })).capabilities.length, 0);
});
