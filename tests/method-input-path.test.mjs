import assert from 'node:assert/strict';
import test from 'node:test';
import { paperMethodInputContainerPath } from '../src/bioproblem/paper_agents/runtime.ts';
import { buildPaperMethodDockerLaunch } from '../src/bioproblem/paper_agents/model_gateway.ts';

test('method mounts retain format suffix for compressed CSV and h5ad readers', () => {
  assert.equal(paperMethodInputContainerPath('Stim48hr/GPR137.csv.gz', 0), '/bioproblem/inputs/input-01.gz');
  assert.equal(paperMethodInputContainerPath('matrix.h5ad', 1), '/bioproblem/inputs/input-02.h5ad');
  assert.equal(paperMethodInputContainerPath('data', 2), '/bioproblem/inputs/input-03');
});

test('read-only runtime redirects scientific library caches into writable tmpfs', () => {
  const launch = buildPaperMethodDockerLaunch({ dockerImageDigest: 'sha256:' + 'a'.repeat(64),
    containerIdPath: 'run.cid', outputDirectory: 'output', inputMounts: [],
    gateway: { proxyToken: 'fixture', containerBaseUrl: 'http://localhost:1' }, provider: 'fixture', modelId: 'fixture' });
  assert.equal(launch.env.NUMBA_CACHE_DIR, '/tmp/numba');
  assert.equal(launch.env.MPLCONFIGDIR, '/tmp/matplotlib');
  assert.ok(launch.args.includes('NUMBA_CACHE_DIR'));
});
