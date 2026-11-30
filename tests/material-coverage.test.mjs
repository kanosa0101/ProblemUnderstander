import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectMaterialCoverage } from '../src/bioproblem/material_coverage.ts';
test('available raw data omitted from a resource is actionable, not missing source', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bio-coverage-'));t.after(() => rmSync(root, { recursive: true, force: true }));
  const raw = join(root, 'raw'), resource = join(root, 'resource');mkdirSync(raw);mkdirSync(resource);
  writeFileSync(join(raw, 'Rest.csv'), 'same');writeFileSync(join(resource, 'Rest.csv'), 'same');
  writeFileSync(join(raw, 'Stim48hr.csv'), 'new data');
  writeFileSync(join(raw, 'stale.csv'), 'new');writeFileSync(join(resource, 'stale.csv'), 'old');
  const result = inspectMaterialCoverage(raw, resource, ['Rest.csv', 'Stim48hr.csv', 'stale.csv', 'absent.csv']);
  assert.deepEqual(result.map(x => x.status), ['available', 'resource_missing', 'resource_stale', 'source_missing']);
  assert.match(result[1].nextAction, /expand.*review/i);
  assert.match(result[3].nextAction, /retrieve/i);
  assert.throws(() => inspectMaterialCoverage(raw, resource, ['../outside.csv']), /relative/);
});
