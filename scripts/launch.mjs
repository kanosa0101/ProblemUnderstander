import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

export const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
export function launchOptions(mode, args = [], root = projectRoot, environment = process.env) {
  if (!['pi', 'web'].includes(mode)) throw Error('Expected pi or web');
  const python = environment.BIOPROBLEM_PYTHON || resolve(root, '.bioproblem/paper-prep-env', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!existsSync(python)) throw Error('Preparation Python not found. Run npm run setup, or set BIOPROBLEM_PYTHON to an interpreter path.');
  const entry = resolve(root, 'node_modules', mode === 'pi'
    ? '@earendil-works/pi-coding-agent/dist/bundle/cli.js' : 'pi-web-ui/bin/pi-web-ui.mjs');
  if (!existsSync(entry)) throw Error('Node dependencies not found. Run npm ci first.');
  return { command: process.execPath,
    args: mode === 'pi' ? [entry, ...args] : [entry, ...args, '--cwd', root, '--host', '127.0.0.1', '--port', environment.PROBLEM_UNDERSTANDER_PORT || '8787'],
    options: { cwd: root, env: { ...environment, BIOPROBLEM_PYTHON: python, PYTHONIOENCODING: 'utf-8' }, stdio: 'inherit' } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const spec = launchOptions(process.argv[2], process.argv.slice(3));
    const child = spawn(spec.command, spec.args, spec.options);
    child.on('error', error => { console.error(error.message); process.exitCode = 1; });
    child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
