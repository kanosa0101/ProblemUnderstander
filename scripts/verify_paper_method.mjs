// Container/path adapter only. MCP protocol, timeouts, schemas and case checking
// are implemented by the unchanged vendored verifier, not a generated client.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const helper = resolve(root, 'vendor/Paper2Agent/skills/paper2agent/paper2mcp/scripts/verify_mcp_server.py');
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

export function buildVerificationArgs(config) {
  if (config.externalService !== undefined && config.externalService !== 'alphagenome') throw Error('Unsupported external service.');
  if (!/^sha256:[a-f0-9]{64}$/.test(config.image)) throw Error('Acceptance requires an immutable image digest.');
  for (const path of [config.server, config.cwd]) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) throw Error('Invalid container source path.');
  }
  const startup = config.timeout ?? 30;
  const call = config.callTimeout ?? 60;
  if (![startup, call].every(x => Number.isFinite(x) && x > 0)) throw Error('Timeouts must be positive.');
  const output = resolve(config.output);
  return ['run', '--rm', '--network', config.externalService ? 'bridge' : 'none',
    ...(config.externalService ? ['--add-host', 'host.docker.internal:host-gateway',
      '--env', 'BIOPROBLEM_ALPHAGENOME_GRPC_ADDRESS', '--env', 'BIOPROBLEM_ALPHAGENOME_GRPC_TOKEN'] : []),
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--memory', '2g', '--cpus', '2', '--pids-limit', '128', '--cidfile', resolve(output, 'container.cid'),
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m', '--tmpfs', '/bioproblem/output:rw,nosuid,nodev,size=480m',
    '-e', 'MPLCONFIGDIR=/tmp/matplotlib', '-e', 'NUMBA_CACHE_DIR=/tmp/numba', '-e', 'PYTHONDONTWRITEBYTECODE=1',
    '-v', `${helper}:/bioproblem/verification/verify_mcp_server.py:ro`,
    '-v', `${resolve(config.inputs)}:/bioproblem/inputs:ro`,
    '-v', `${resolve(config.expected)}:/bioproblem/verification/expected.json:ro`,
    '-v', `${resolve(config.cases)}:/bioproblem/verification/cases.json:ro`,
    '-v', `${output}:/bioproblem/exported-output:rw`, '--entrypoint', 'python', config.image,
    '/bioproblem/verification/verify_mcp_server.py', '--server', config.server, '--cwd', config.cwd,
    '--expected', '/bioproblem/verification/expected.json', '--cases', '/bioproblem/verification/cases.json',
    '--require-all-tools', '--timeout', String(startup), '--call-timeout', String(call),
    '--report', '/bioproblem/exported-output/upstream-report.json'];
}

export function verifyPaperMethod(config) {
  if (config.externalService === 'alphagenome') return verifyWithPredictionGateway(config);
  return executeVerification(config);
}

async function verifyWithPredictionGateway(config) {
  buildVerificationArgs(config);
  const { createPaperMethodPredictionGateway } = await import('../src/bioproblem/paper_agents/prediction_gateway.ts');
  const gateway = await createPaperMethodPredictionGateway();
  try { return executeVerification(config, gateway); }
  finally { await gateway.close(); }
}

function executeVerification(config, gateway) {
  const args = buildVerificationArgs(config);
  const output = resolve(config.output);
  if (existsSync(output)) throw Error('Use a new acceptance output directory; preserve previous attempts.');
  mkdirSync(output, { recursive: true });
  const invocation = { image: config.image, helper, helperSha256: hash(helper),
    ...(config.externalService ? { externalService: config.externalService } : {}),
    casesSha256: hash(resolve(config.cases)), expectedSha256: hash(resolve(config.expected)),
    command: ['docker', ...args], startedAt: new Date().toISOString() };
  writeFileSync(resolve(output, 'invocation.json'), JSON.stringify(invocation, null, 2));
  const count = JSON.parse(readFileSync(config.cases, 'utf8')).length;
  const run = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    ...(gateway ? { env: { ...process.env,
      BIOPROBLEM_ALPHAGENOME_GRPC_ADDRESS: gateway.containerAddress,
      BIOPROBLEM_ALPHAGENOME_GRPC_TOKEN: gateway.proxyToken } } : {}),
    timeout: ((config.timeout ?? 30) * 4 + (config.callTimeout ?? 60) * Math.max(count, 1) + 30) * 1000 });
  const redact = value => gateway ? (value ?? '').replaceAll(gateway.proxyToken, '[prediction gateway token redacted]') : (value ?? '');
  writeFileSync(resolve(output, 'stdout.txt'), redact(run.stdout));
  writeFileSync(resolve(output, 'stderr.txt'), redact(run.stderr));
  const cid = resolve(output, 'container.cid');
  if (existsSync(cid)) {
    const id = readFileSync(cid, 'utf8').trim();
    if (/^[a-f0-9]{64}$/.test(id)) spawnSync('docker', ['rm', '-f', id], { timeout: 10000, windowsHide: true, encoding: 'utf8' });
  }
  const reportPath = resolve(output, 'upstream-report.json');
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : undefined;
  const summary = { success: run.status === 0 && report?.success === true, exitCode: run.status,
    error: run.error?.message, reportPath, image: config.image, helperSha256: invocation.helperSha256,
    completedAt: new Date().toISOString(), providerApiCalls: gateway ? null : 0 };
  writeFileSync(resolve(output, 'acceptance-summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: node scripts/verify_paper_method.mjs config.json');
    const summary = await verifyPaperMethod(JSON.parse(readFileSync(resolve(process.argv[2]), 'utf8')));
    console.log(JSON.stringify(summary));
    if (!summary.success) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
