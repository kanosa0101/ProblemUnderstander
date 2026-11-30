import assert from 'node:assert/strict';
import test from 'node:test';
import { methodRunSignature, matchingMethodRun } from '../src/bioproblem/method_reuse.ts';

const fixture = () => ({ toolRunId: 'original', operation: 'paper_method', status: 'completed', problemId: 'problem-A',
  contextVersion: 1, claimIds: ['old-claim'], query: { paperAgentId: 'method', toolName: 'compute',
    model: { provider: 'fixture', modelId: 'model' }, arguments: { seed: 4, nested: { a: 1, b: 2 } },
    inputFilesRequested: ['data.csv'], inputFiles: [{ path: 'data.csv', sha256: 'input-hash', sizeBytes: 8 }] },
  provenance: { manifestSha256: 'manifest', sourceRevision: 'revision', dockerImageDigest: 'image', validationReportSha256: 'report' },
  outputArtifacts: [{ path: 'output.csv', sha256: 'output-hash' }] });

test('reuse keeps original computation identity despite new Claims or reordered JSON keys', () => {
  const original = fixture(), proposed = fixture();
  proposed.toolRunId = 'not-yet-executed'; proposed.status = 'running'; proposed.claimIds = ['new-claim'];
  proposed.query.arguments = { nested: { b: 2, a: 1 }, seed: 4 };
  assert.equal(methodRunSignature(original), methodRunSignature(proposed));
  assert.equal(matchingMethodRun([original], proposed, r => r.outputArtifacts), original);
});

test('changes to data, parameters, scientific context, method or model prevent reuse', () => {
  const edits = [r => r.problemId = 'other', r => r.contextVersion++, r => r.query.arguments.seed++,
    r => r.query.inputFiles[0].sha256 = 'changed', r => r.query.inputFiles[0].sizeBytes++,
    r => r.provenance.manifestSha256 = 'changed', r => r.provenance.sourceRevision = 'changed',
    r => r.provenance.dockerImageDigest = 'changed', r => r.provenance.validationReportSha256 = 'changed',
    r => r.query.model.modelId = 'changed', r => r.query.toolName = 'other'];
  for (const edit of edits) {
    const proposed = fixture(); edit(proposed);
    assert.equal(matchingMethodRun([fixture()], proposed, r => r.outputArtifacts), undefined);
  }
});

test('failed, missing or tampered outputs never qualify, even with identical signatures', () => {
  for (const status of ['failed', 'blocked', 'running']) {
    assert.equal(matchingMethodRun([{ ...fixture(), status }], fixture(), r => r.outputArtifacts), undefined);
  }
  assert.equal(matchingMethodRun([fixture()], fixture(), () => []), undefined);
  assert.equal(matchingMethodRun([fixture()], fixture(), () => { throw new Error('hash mismatch'); }), undefined);
});
