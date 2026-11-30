import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVerificationArgs } from '../scripts/verify_paper_method.mjs';

test('method acceptance invokes the unchanged upstream verifier in an immutable container', () => {
  const args = buildVerificationArgs({ image: `sha256:${'a'.repeat(64)}`, server: '/opt/signature/server.py',
    cwd: '/opt/signature', inputs: '.', expected: 'package.json', cases: 'package.json', output: 'acceptance-output' });
  assert.ok(args.includes(`sha256:${'a'.repeat(64)}`));
  assert.ok(args.includes('/bioproblem/verification/verify_mcp_server.py'));
  assert.ok(args.some(x => x.includes('vendor') && x.includes('verify_mcp_server.py')));
  assert.ok(args.includes('--require-all-tools'));
  assert.ok(args.includes('--call-timeout'));
  assert.ok(args.includes('--read-only'));
  assert.ok(args.includes('none'));
  assert.equal(args.includes('-c'), false, 'no generated transport-client code');
});

test('acceptance rejects mutable images and unsafe container source paths before execution', () => {
  const config = { image: 'some-image:latest', server: '/opt/server.py', cwd: '/opt', inputs: '.', expected: 'package.json', cases: 'package.json', output: 'x' };
  assert.throws(() => buildVerificationArgs(config), /immutable|digest/);
  assert.throws(() => buildVerificationArgs({ ...config, image: `sha256:${'a'.repeat(64)}`, server: '/opt/../server.py' }), /path/);
});
