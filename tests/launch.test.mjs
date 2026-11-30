import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOptions, projectRoot } from '../scripts/launch.mjs';

test('launcher selects the local preparation Python without a shell export', () => {
  const spec = launchOptions('pi', ['--mode', 'rpc'], projectRoot, {});
  assert.equal(spec.options.cwd, projectRoot);
  assert.match(spec.options.env.BIOPROBLEM_PYTHON, /paper-prep-env/);
  assert.equal(spec.options.env.PYTHONIOENCODING, 'utf-8');
  assert.deepEqual(spec.args.slice(1), ['--mode', 'rpc']);
});
test('web launcher pins workspace and loopback even if conflicting flags are supplied', () => {
  const spec = launchOptions('web', ['--host', '0.0.0.0'], projectRoot, { PROBLEM_UNDERSTANDER_PORT: '8989' });
  assert.deepEqual(spec.args.slice(-6), ['--cwd', projectRoot, '--host', '127.0.0.1', '--port', '8989']);
});
test('launcher diagnoses missing Python before opening a UI', () => {
  assert.throws(() => launchOptions('pi', [], projectRoot, { BIOPROBLEM_PYTHON: 'not-an-installed-interpreter' }), /npm run setup/);
});
