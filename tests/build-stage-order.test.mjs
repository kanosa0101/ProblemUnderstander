import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPaperAgentBuildTask, updatePaperAgentBuildStage } from '../src/bioproblem/paper_agents/builder/task.ts';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bioproblem-stage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.bioproblem'));
  writeFileSync(join(root, '.bioproblem', 'artifact.json'), '{}');
  const task = createPaperAgentBuildTask(root, { problemId: 'synthetic', paperAgentId: 'fixture',
    paperId: 'fixture', title: 'fixture', paperReference: 'fixture', claimIds: [],
    capabilities: ['paper_resources', 'method_tools'] });
  // These tests cover the pre-existing stage graph on a historical schema-1 task.
  // New workflow enforcement is exercised in method-workflow-integration.test.mjs.
  delete task.methodWorkflow;
  writeFileSync(join(root, '.bioproblem', 'paper-agent-builds', task.taskId, 'task.json'), JSON.stringify(task));
  const update = (stage, status = 'passed') => updatePaperAgentBuildStage(root, {
    taskId: task.taskId, stage, status, summary: 'synthetic stage-order fixture',
    artifactPaths: ['.bioproblem/artifact.json'],
  });
  return { update };
}

test('method adaptation cannot start or pass before native reference execution', (t) => {
  const { update } = fixture(t);
  for (const status of ['in_progress', 'passed']) {
    assert.throws(() => update('method_tool_adaptation', status), /reference_execution/);
  }
});

test('source retry invalidates completed downstream work without deleting history', (t) => {
  const { update } = fixture(t);
  for (const stage of ['source_discovery', 'paper_resource_preparation', 'paper_resource_review',
    'method_repository_review', 'reference_execution', 'method_tool_adaptation', 'independent_review', 'runtime_validation']) update(stage);
  const revised = update('reference_execution', 'in_progress');
  assert.equal(revised.stages.runtime_validation.status, 'pending');
  assert.equal(revised.stages.independent_review.status, 'pending');
  assert.equal(revised.stages.paper_resource_review.status, 'passed');
  assert.ok(revised.history.some(x => x.stage === 'runtime_validation' && x.status === 'passed'));
  assert.notEqual(revised.overallStatus, 'ready');
});

test('resource branch can finish while method reference is blocked', (t) => {
  const { update } = fixture(t);
  update('source_discovery');
  update('method_repository_review');
  update('reference_execution', 'blocked');
  update('paper_resource_preparation');
  const task = update('paper_resource_review');
  assert.equal(task.overallStatus, 'partial');
  assert.equal(task.stages.runtime_validation.status, 'pending');
});
