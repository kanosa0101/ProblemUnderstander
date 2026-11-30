// Local environment preflight only. Never calls an LLM or marks a method validated.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const image = args[0];
const reportPath = args[1];
const modules = args.slice(2);
if (!image || !reportPath || !modules.length || modules.some(x => !/^[a-zA-Z_]\w*(\.\w+)*$/.test(x))) {
  throw new Error('Usage: node scripts/check_paper_method_image.mjs IMAGE NEW_REPORT.json MODULE [MODULE ...]');
}
const invoke = (commandArgs) => {
  const r = spawnSync('docker', commandArgs, { encoding: 'utf8', windowsHide: true, timeout: 120_000, maxBuffer: 2_000_000 });
  return { exitCode: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error?.message };
};
const identity = invoke(['image', 'inspect', image, '--format', '{{.Id}}']);
const digest = identity.stdout.trim();
if (identity.exitCode !== 0 || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error(`Cannot resolve image: ${identity.stderr}`);
const python = `import importlib, importlib.metadata, json, subprocess, sys
names = json.loads(sys.argv[1])
check = subprocess.run([sys.executable, '-m', 'pip', 'check'], capture_output=True, text=True)
print(json.dumps({'python': sys.version, 'dependencies': {p.metadata['Name']: p.version for p in importlib.metadata.distributions()}, 'pip_check': {'code': check.returncode, 'stdout': check.stdout, 'stderr': check.stderr}}), flush=True)
if check.returncode: sys.exit(check.returncode)
for name in names:
    importlib.import_module(name)
    print(json.dumps({'imported': name}), flush=True)
`;
const command = ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges', '--memory', '2g', '--cpus', '2', '--pids-limit', '128',
  '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m', '-e', 'MPLCONFIGDIR=/tmp/matplotlib', '-e', 'NUMBA_CACHE_DIR=/tmp/numba',
  '--entrypoint', 'python', digest, '-c', python, JSON.stringify(modules)];
const result = invoke(command);
const report = { schemaVersion: 1, kind: 'environment_preflight', observedAt: new Date().toISOString(),
  requestedImage: image, dockerImageDigest: digest, modules, command, ...result,
  status: result.exitCode === 0 && !result.error ? 'passed' : 'failed',
  methodValidated: false, limitation: 'Dependency consistency and imports only; native execution, scientific comparison and MCP calls remain required.' };
writeFileSync(resolve(reportPath), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: report.status, dockerImageDigest: digest, reportPath: resolve(reportPath), methodValidated: false }));
process.exitCode = report.status === 'passed' ? 0 : 1;
