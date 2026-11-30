import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import test from 'node:test';
import { workflowInstructions, verifyMethodWorkflow } from '../scripts/paper_method_workflow.mjs';
import { createPaperAgentBuildTask, updatePaperAgentBuildStage } from '../src/bioproblem/paper_agents/builder/task.ts';

// Synthetic records exercise the adapter/checker, not scientific or live-agent evidence.
const hash = text => createHash('sha256').update(text).digest('hex');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bp-workflow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, data) => {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text);
    return hash(text);
  };
  const source = put('repo/example.py', '# synthetic source\n');
  const state = { schema_version: 1, route: 'python', repository: { url: 'synthetic:test', commit: 'a'.repeat(40) },
    tutorials: [{ id: 'example', module: 'example', source: 'repo/example.py', sha256: source }], exclusions: [], runs: [] };
  for (const [i, role] of ['environment', 'scanner', 'executor', 'implementer', 'verifier'].entries()) {
    const report = `reports/${role}.json`;
    const run = { id: role, role, task: i < 2 ? 'project' : 'example', agent_id: `synthetic_${role}`,
      status: 'succeeded', started_at: `2026-01-01T00:00:${i * 2}0Z`, finished_at: `2026-01-01T00:00:${i * 2}1Z`,
      owned_paths: [report], report, report_sha256: put(report, { synthetic: true }) };
    // Explicit valid timestamps, sequential and non-overlapping.
    run.started_at = new Date(Date.UTC(2026, 0, 1, 0, i, 0)).toISOString();
    run.finished_at = new Date(Date.UTC(2026, 0, 1, 0, i, 1)).toISOString();
    if (role === 'executor') { run.owned_paths.push('reference.txt'); run.produced_files = { 'reference.txt': put('reference.txt', 'synthetic result') }; }
    if (role === 'implementer') { run.owned_paths.push('src/tools/example.py'); run.produced_files = { 'src/tools/example.py': put('src/tools/example.py', '# synthetic wrapper') }; }
    if (role === 'verifier') { run.owned_paths.push('src/tools/example.py'); run.implementation_run_id = 'implementer'; run.tested_files = state.runs[3].produced_files; }
    state.runs.push(run);
  }
  const save = () => put('reports/agent-runs.json', state);
  save(); return { root, put, state, save };
}
test('instruction routing reads original files without copying role text', () => {
  for (const phase of ['start', 'selection', 'execution', 'implementation', 'verification', 'integration', 'runtime', 'delivery', 'r', 'cli']) {
    for (const file of workflowInstructions(phase).files) assert.equal(hash(readFileSync(file.path)), file.sha256);
  }
  assert.throws(() => workflowInstructions('invented'), /Unknown/);
});
test('actual upstream checker accepts valid synthetic phases and rejects stale source', t => {
  const f = fixture(t);
  for (const phase of ['setup', 'execution', 'extraction', 'verification']) assert.equal(verifyMethodWorkflow(f.root, phase).success, true);
  f.put('repo/example.py', '# changed');
  assert.throws(() => verifyMethodWorkflow(f.root, 'verification'), /SHA-256|hash/i);
});
test('actual checker rejects reused implementer identity and phase violations', t => {
  const f = fixture(t);
  f.state.runs[4].agent_id = 'synthetic_implementer'; f.save();
  assert.throws(() => verifyMethodWorkflow(f.root, 'verification'), /implementer/);
  f.state.runs[4].agent_id = 'synthetic_verifier';
  f.state.runs[4].started_at = f.state.runs[3].started_at; f.save();
  assert.throws(() => verifyMethodWorkflow(f.root, 'verification'), /before|barrier|conflict/i);
});
test('new method task cannot mark setup passed without original workflow records', t => {
  const f = fixture(t);
  const task = createPaperAgentBuildTask(f.root, { paperAgentId: 'synthetic', paperId: 'synthetic', title: 'synthetic', paperReference: 'synthetic', claimIds: [], capabilities: ['method_tools'] });
  assert.equal(task.methodWorkflow, 'repository_conversion_v1');
  f.put('.bioproblem/source.json', { synthetic: true });
  const input = { taskId: task.taskId, status: 'passed', summary: 'Synthetic fixture', artifactPaths: ['.bioproblem/source.json'] };
  updatePaperAgentBuildStage(f.root, { ...input, stage: 'source_discovery' });
  assert.throws(() => updatePaperAgentBuildStage(f.root, { ...input, stage: 'method_repository_review' }), /workflow setup failed/);
  const project = join(f.root, '.bioproblem/paper-agent-builds', task.taskId, 'method-project');
  mkdirSync(project);
  for (const path of ['repo', 'reports', 'src', 'reference.txt']) cpSync(join(f.root, path), join(project, path), { recursive: true });
  assert.equal(updatePaperAgentBuildStage(f.root, { ...input, stage: 'method_repository_review' }).stages.method_repository_review.status, 'passed');
  writeFileSync(join(project, 'repo/example.py'), 'changed source');
  assert.throws(() => updatePaperAgentBuildStage(f.root, { ...input, stage: 'reference_execution' }), /SHA-256|hash/i);
});
test('complete gate preserves container paths and invokes original checker in Docker', { skip: !process.env.BIOPROBLEM_TEST_WORKFLOW_IMAGE }, t => {
  const f = fixture(t);
  const inventory = ['example']; const cases = [{ name: 'positive', tool: 'example', arguments: {}, expected_subset: { ok: true } }];
  const files = {};
  files['reports/expected-mcp-tools.json'] = f.put('reports/expected-mcp-tools.json', inventory);
  files['reports/mcp-acceptance-cases.json'] = f.put('reports/mcp-acceptance-cases.json', cases);
  for (const kind of ['project', 'clean']) {
    const path = `reports/mcp-${kind}-environment.json`;
    files[path] = f.put(path, { success: true, mode: 'calls', require_all_tools: true, expected: inventory, actual: inventory,
      missing: [], unexpected: [], server: '/project/src/project_mcp.py', python: `/env/${kind}/bin/python`,
      cases: [{ name: 'positive', tool: 'example', success: true }] });
  }
  for (const path of ['src/project_mcp.py', 'src/requirements.txt', 'USAGE.md']) files[path] = f.put(path, 'synthetic only');
  f.put('reports/workflow-runtime.json', { image: process.env.BIOPROBLEM_TEST_WORKFLOW_IMAGE });
  f.state.completion = { finished_at: '2026-01-01T00:10:00Z', files }; f.save();
  assert.throws(() => verifyMethodWorkflow(f.root, 'complete'), /delivery report/);
  // Deliberately synthetic bytes: the workflow checks hashes, not ZIP semantics.
  files['dist/fixture.zip'] = f.put('dist/fixture.zip', 'synthetic archive stand-in');
  files['reports/delivery-validation.json'] = f.put('reports/delivery-validation.json', { synthetic: true }); f.save();
  const result = verifyMethodWorkflow(f.root, 'complete');
  assert.deepEqual(result.exposed_tools, inventory);
  f.put('src/project_mcp.py', 'changed');
  assert.throws(() => verifyMethodWorkflow(f.root, 'complete'), /SHA-256|hash/i);
});
