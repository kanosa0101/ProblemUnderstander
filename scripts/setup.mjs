import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from './launch.mjs';

function run(command, args) {
  const result = spawnSync(command, args, { cwd: projectRoot, stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0) throw Error(result.error?.message || `${command} exited with ${result.status}`);
}
try {
  const basePython = process.argv[2] || (process.platform === 'win32' ? 'python' : 'python3');
  const environment = resolve(projectRoot, '.bioproblem/paper-prep-env');
  const python = resolve(environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!existsSync(python)) {
    run(basePython, ['-c', 'import sys; assert sys.version_info >= (3, 11), "Python 3.11 or later is required"']);
    run(basePython, ['-m', 'venv', environment]);
  }
  run(python, ['-c', 'import sys; assert sys.version_info >= (3, 11), "Python 3.11 or later is required"']);
  run(python, ['-m', 'pip', 'install', '-r', 'requirements.txt', '-r', 'requirements-paper-prep.txt']);
  run(process.execPath, ['scripts/check_installation.mjs']);
  console.log('Setup complete. Run npm run pi to configure your model and trust the project.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
