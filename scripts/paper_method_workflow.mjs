// Host adapter only: the vendored workflow owns role instructions and validation.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = resolve(import.meta.dirname, '../vendor/Paper2Agent/skills/paper2agent/paper2mcp');
const helper = resolve(upstream, 'scripts/verify_workflow.py');
const expectedHash = '062e7c40855c59abdf126e61455c03905145e6e4b9110236c90231c725f13115';
export const methodWorkflowPolicy = 'repository_conversion_v1';
export const methodWorkflowGates = {
  method_repository_review: 'setup', reference_execution: 'execution',
  method_tool_adaptation: 'extraction', independent_review: 'verification', runtime_validation: 'complete',
};
const instructions = {
  start: ['SKILL.md.disabled', 'references/orchestration.md', 'references/workflow-state.md',
    'references/language-routing.md', 'references/tool-selection-and-wrapping.md', 'references/runtime.md'],
  selection: ['references/prompts/setup-and-discovery.md', 'references/agents/environment-python-manager.md', 'references/agents/tutorial-scanner.md'],
  execution: ['references/prompts/tutorial-execution.md', 'references/agents/tutorial-executor.md'],
  implementation: ['references/prompts/tool-extraction-and-testing.md', 'references/agents/tutorial-tool-extractor-implementor.md'],
  verification: ['references/agents/test-verifier-improver.md', 'references/runtime-verification.md'],
  integration: ['references/prompts/mcp-integration.md', 'references/runtime-verification.md'],
  runtime: ['references/prompts/runtime-requirements.md', 'references/runtime-verification.md'],
  delivery: ['references/prompts/usage-documentation.md', 'references/output-delivery.md', 'references/workflow-state.md'],
  r: ['references/routes/r.md'], cli: ['references/routes/cli.md'],
};
export function workflowInstructions(phase = 'start') {
  if (!instructions[phase]) throw Error(`Unknown instruction phase: ${phase}`);
  return { policy: methodWorkflowPolicy, phase, skillRoot: upstream,
    files: instructions[phase].map(file => {
      const path = resolve(upstream, file);
      return { path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
    }) };
}
export function verifyMethodWorkflow(project, through = 'complete') {
  if (!['setup', 'execution', 'extraction', 'verification', 'complete'].includes(through)) throw Error('Unknown workflow gate.');
  const helperSha256 = createHash('sha256').update(readFileSync(helper)).digest('hex');
  if (helperSha256 !== expectedHash) throw Error('Workflow helper changed; review upstream provenance before use.');
  // This helper only reads JSON/source artifacts. Scientific code runs in Docker.
  let command = process.env.BIOPROBLEM_WORKFLOW_PYTHON || 'python';
  let args = [helper, '--project-root', resolve(project), '--through', through];
  if (through === 'complete') {
    const state = JSON.parse(readFileSync(resolve(project, 'reports/agent-runs.json'), 'utf8'));
    const files = Object.keys(state.completion?.files ?? {});
    if (!files.includes('reports/delivery-validation.json') || !files.some(path => /^dist\/.+\.zip$/.test(path))) {
      throw Error('Complete workflow requires the hashed delivery report and dist ZIP from the original delivery contract.');
    }
    // Preserve the absolute /project paths in genuine container MCP reports.
    // Never rewrite their server/interpreter fields to make a host check pass.
    const runtime = JSON.parse(readFileSync(resolve(project, 'reports/workflow-runtime.json'), 'utf8'));
    if (!/^sha256:[a-f0-9]{64}$/.test(runtime.image)) throw Error('Workflow runtime requires an immutable image digest.');
    command = 'docker';
    args = ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--memory', '512m', '--cpus', '1', '--pids-limit', '64',
      '-e', 'PYTHONDONTWRITEBYTECODE=1', '-v', `${resolve(project)}:/project:ro`,
      '-v', `${helper}:/checker/verify_workflow.py:ro`, '--entrypoint', 'python', runtime.image,
      '/checker/verify_workflow.py', '--project-root', '/project', '--through', through];
  }
  const result = spawnSync(command, args,
    { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  let report;
  try { report = JSON.parse(result.stdout); } catch { /* Retain the process error below. */ }
  if (result.status !== 0 || report?.success !== true) {
    throw Error(`Repository workflow ${through} failed: ${JSON.stringify(report?.errors ?? result.error?.message ?? result.stderr ?? 'Missing report')}`);
  }
  return { ...report, helperSha256 };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command, value, gate] = process.argv.slice(2);
    if (command === 'instructions') console.log(JSON.stringify(workflowInstructions(value), null, 2));
    else if (command === 'check' && value) console.log(JSON.stringify(verifyMethodWorkflow(value, gate), null, 2));
    else throw Error('Usage: paper_method_workflow.mjs instructions [phase] | check <method-project> [gate]');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
