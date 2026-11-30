import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { workflowInstructions } from './paper_method_workflow.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, message: error.message }); }
}
function run(command, args) {
  const r = spawnSync(command, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status !== 0) throw Error(r.error?.message || r.stderr.trim() || r.stdout.trim() || 'Process failed');
}
check('Node.js 22.19 or later', () => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 22 && minor < 19) throw Error('Upgrade Node.js');
});
check('Installed Node dependencies', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  for (const name of Object.keys(pkg.dependencies)) {
    if (!existsSync(resolve(root, 'node_modules', name, 'package.json'))) throw Error(`Run npm ci: missing ${name}`);
  }
});
const python = resolve(root, '.bioproblem/paper-prep-env', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
check('Python source preparation environment', () => run(python, ['scripts/prepare_paper_sources.py', 'check-runtime']));
check('Database adapter imports', () => run(process.env.BIOPROBLEM_PYTHON || python,
  ['-c', "import runpy; runpy.run_path('scripts/database_adapter.py', run_name='installation_check')"]));
check('Method preparation workflow files', () => {
  for (const phase of ['start', 'selection', 'execution', 'implementation', 'verification', 'integration', 'runtime', 'delivery', 'r', 'cli']) {
    workflowInstructions(phase);
  }
});
const docker = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
console.log(JSON.stringify({ checks: results, docker: docker.status === 0 ? 'available' : 'unavailable; required for containerized methods', modelRequests: 0 }, null, 2));
process.exitCode = results.some(r => !r.ok) ? 1 : 0;
