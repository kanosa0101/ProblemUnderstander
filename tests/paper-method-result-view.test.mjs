import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { paperMethodResultView } from '../src/bioproblem/paper_agents/result_view.ts';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bp-result-view-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test('large duplicated MCP metadata is archived exactly while counts and output paths remain available', t => {
  const directory = fixture(t);
  const data = { metadata: { genes_used: Array.from({ length: 42055 }, (_, i) => `GENE_${i}`), sample_count: 8 },
    output_files: { scores: 'output/scores.csv' }, estimated_sources: 295 };
  const raw = { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false };
  const original = JSON.stringify(raw);
  const view = paperMethodResultView(raw, directory, '.bioproblem/workspaces/synthetic/method-runs/synthetic');
  const archived = readFileSync(join(directory, 'mcp-result.json'));
  assert.deepEqual(JSON.parse(archived), raw);
  assert.equal(createHash('sha256').update(archived).digest('hex'), view.archive.sha256);
  assert.equal(JSON.stringify(raw), original);
  assert.equal(view.result.summary.metadata.genes_used.count, 42055);
  assert.equal(view.result.summary.estimated_sources, 295);
  assert.equal(view.result.summary.output_files.scores, 'output/scores.csv');
  assert.ok(Buffer.byteLength(JSON.stringify(view.result)) < 16384);
  assert.match(view.result.notice, /incomplete/);
});
test('small method results keep their existing shape and error status', t => {
  const raw = { content: [{ type: 'text', text: 'Specific method error' }], isError: true };
  const view = paperMethodResultView(raw, fixture(t), 'synthetic');
  assert.equal(view.result, raw);
});
test('oversized non-JSON errors retain an explicit error and a recoverable original', t => {
  const directory = fixture(t);
  const raw = { content: [{ type: 'text', text: 'A diagnostic\n'.repeat(5000) }], isError: true };
  const view = paperMethodResultView(raw, directory, 'synthetic');
  assert.equal(view.result.isError, true);
  assert.equal(view.result.summary.truncated, true);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, 'mcp-result.json'), 'utf8')), raw);
});
