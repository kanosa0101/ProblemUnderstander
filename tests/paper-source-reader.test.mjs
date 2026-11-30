import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { readPaperSource } from '../src/bioproblem/paper_agents/source_reader.ts';
import bioproblemExtension from '../src/bioproblem/extension.ts';

const project = resolve(import.meta.dirname, '..');
const digest = value => createHash('sha256').update(value).digest('hex');
function fixture(t, existingRoot) {
  const parent = resolve(project, '.bioproblem/test-runs/source-reader-fixtures');
  mkdirSync(parent, { recursive: true });
  const root = existingRoot ?? mkdtempSync(resolve(parent, 'case-'));
  if (!existingRoot) t.after(() => { assert.equal(dirname(root), parent); rmSync(root, { recursive: true, force: true }); });
  const id = `reader_${randomUUID().replaceAll('-', '')}`;
  const paperAgentId = `pa_${id}`;
  const prefix = `.bioproblem/papers/${id}`;
  const directory = resolve(root, prefix), agent = resolve(root, '.bioproblem/paper-agents', paperAgentId);
  for (const path of [directory, agent]) {
    mkdirSync(path, { recursive: true });
    if (existingRoot) t.after(() => { assert.ok(path.startsWith(resolve(project, '.bioproblem'))); rmSync(path, { recursive: true, force: true }); });
  }
  const rawText = `Methods: factual source observation.\nLong source ${'x'.repeat(3000)}.\n`;
  const table = 'gene,condition,value,note\nGPR137,Rest,0.020,quoted=value\nGPR137,Rest,0.002,second\nGPR137,Stim,0.40,"two\nlines"\nOTHER,Rest,0.7,last\n';
  const tablePath = `${prefix}/references/s002.csv`, textPath = `${prefix}/source.txt`, rawTablePath = `${prefix}/table.csv`;
  const readingPath = `${prefix}/references/paper.md`;
  const tableText = `Table data: ${tablePath}\nOriginal source: ${rawTablePath}\nInspect rows/cells in the original and exported table; no scientific interpretation was performed.`;
  const readable = rawText + tableText + '\n';
  mkdirSync(resolve(directory, 'references'));
  for (const [path, bytes] of [[textPath, rawText], [rawTablePath, table], [tablePath, table], [readingPath, readable]]) writeFileSync(resolve(root, path), bytes);
  const index = { schemaVersion: 1, format: 'bioproblem-source-index', paperId: `package:${id}`,
    status: 'source_indexed', semanticReview: 'not_performed', mainSourceId: 's001',
    sources: [{ sourceId: 's001', path: textPath, sha256: digest(rawText), kind: 'text' },
      { sourceId: 's002', path: rawTablePath, sha256: digest(table), kind: 'table', originalFilename: 'table.csv',
        extractedArtifacts: [{ path: tablePath, upstreamPath: 'references/s002.csv' }] }],
    artifacts: [{ path: readingPath, sha256: digest(readable) }, { path: tablePath, sha256: digest(table) }],
    passages: rawText.trimEnd().split('\n').map((text, i) => ({ sourceId: 's001',
      locator: { type: 'text_lines', value: `lines ${i + 1}-${i + 1}`, startLine: i + 1, endLine: i + 1 },
      path: readingPath, startLine: i + 1, endLine: i + 1, textSha256: digest(text) })) };
  index.passages.push({ sourceId: 's002', locator: { type: 'table_rows', value: 'table.csv: all source rows; raw values' },
    path: readingPath, startLine: 3, endLine: 5, textSha256: digest(tableText) });
  const indexPath = `${prefix}/source-index.json`, indexBytes = JSON.stringify(index);
  writeFileSync(resolve(root, indexPath), indexBytes);
  const manifest = { paperAgentId, paperId: index.paperId, title: 'Synthetic source reader', version: '1.0.0',
    evidenceResource: { path: indexPath, sha256: digest(indexBytes), status: 'source_indexed' } };
  const manifestPath = resolve(agent, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const registered = [{ paperAgentId, manifestSha256: digest(JSON.stringify(manifest)), evidenceResourceStatus: 'ready', evidenceResourceAssurance: 'structurally_verified' }];
  const query = params => readPaperSource(root, registered, paperAgentId, params);
  return { root, paperAgentId, registered, query, tablePath, manifest, manifestPath, textPath };
}

test('default source inventory discovers table paths and supports bounded pagination without reading the index', t => {
  const f = fixture(t);
  const first = f.query({ limit: 1 });
  assert.equal(first.kind, 'inventory');
  assert.equal(first.sourceCount, 2);
  assert.equal(first.csvArtifactCount, 1);
  assert.equal(first.matchCount, 3);
  assert.equal(first.items.length, 1);
  assert.equal(first.hasMore, true);
  const last = f.query({ offset: 2, limit: 1 });
  assert.equal(last.items[0].entryType, 'table');
  assert.equal(last.items[0].artifactPath, f.tablePath);
  assert.match(last.items[0].artifactSha256, /^[a-f0-9]{64}$/);
  assert.equal(last.hasMore, false);
  assert.equal(f.query({ tablePath: last.items[0].artifactPath, limit: 1 }).matchCount, 4);
  assert.equal(f.query({ sourceId: 's001' }).matchCount, 1);
  assert.equal(f.query({ sourceId: 's001', query: '' }).matchCount, 2);
});

test('source reader returns bounded exact passage text with source/index hashes and original locations', t => {
  const f = fixture(t);
  const result = f.query({ sourceId: 's001', query: 'factual', limit: 1 });
  assert.equal(result.kind, 'passages');
  assert.equal(result.matchCount, 1);
  assert.equal(result.items[0].text, 'Methods: factual source observation.');
  assert.equal(result.items[0].sourcePath, f.textPath);
  assert.equal(result.items[0].originalLocator.value, 'lines 1-1');
  for (const hash of [result.indexSha256, result.items[0].sourceSha256, result.items[0].textSha256]) assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(result.evidenceResourceAssurance, 'structurally_verified');
  assert.equal(result.scientificInterpretation, 'not_performed');
  const long = f.query({ sourceId: 's001', query: 'Long source', limit: 1 });
  assert.equal(long.items[0].textTruncated, true);
  assert.ok(long.items[0].text.length <= 2000);
  assert.ok(long.items[0].textCharCount > 3000);
  assert.equal(f.query({ query: '--help' }).matchCount, 0, 'option-looking query values must remain literal data');
  assert.deepEqual(f.query({ sourceId: 's001', query: 'factual', limit: 1 }), result);
});

test('table reads retain raw strings, exact matching, full group counts and CSV record/physical lines', t => {
  const f = fixture(t);
  const params = { sourceId: 's002', tablePath: f.tablePath, where: [{ column: 'gene', equals: 'GPR137' }],
    columns: ['condition', 'value'], countBy: 'condition', limit: 1, offset: 1 };
  const result = f.query(params);
  assert.equal(result.kind, 'table');
  assert.equal(result.matchCount, 3);
  assert.equal(result.returnedCount, 1);
  assert.equal(result.rows[0].recordNumber, 3);
  assert.deepEqual(result.rows[0].values, { condition: 'Rest', value: '0.002' });
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.groupCounts, [{ value: 'Rest', count: 2 }, { value: 'Stim', count: 1 }]);
  const multiline = f.query({ ...params, columns: ['note'], offset: 2 });
  assert.deepEqual(multiline.rows[0], { recordNumber: 4, physicalLineStart: 4, physicalLineEnd: 5, values: { note: 'two\nlines' } });
  assert.equal(f.query({ tablePath: f.tablePath, where: [{ column: 'note', equals: 'quoted=value' }] }).matchCount, 1);
  assert.equal(f.query({ tablePath: f.tablePath, where: [{ column: 'condition', equals: 'rest' }] }).matchCount, 0);
});

test('source reader rejects missing/blocked/stale registrations, legacy resources and changed original bytes', t => {
  const f = fixture(t);
  assert.throws(() => readPaperSource(f.root, [], f.paperAgentId, {}), /registered/);
  assert.throws(() => readPaperSource(f.root, [{ ...f.registered[0], evidenceResourceStatus: 'blocked' }], f.paperAgentId, {}), /ready|unavailable/);
  assert.throws(() => readPaperSource(f.root, [{ ...f.registered[0], manifestSha256: '0'.repeat(64) }], f.paperAgentId, {}), /manifest|changed/);
  const legacy = { ...f.manifest, evidenceResource: { path: f.textPath, sha256: digest(readFileSync(resolve(f.root, f.textPath))), status: 'reviewed' } };
  writeFileSync(f.manifestPath, JSON.stringify(legacy));
  assert.throws(() => readPaperSource(f.root, [{ ...f.registered[0], manifestSha256: digest(JSON.stringify(legacy)) }], f.paperAgentId, {}), /source_indexed/);
  writeFileSync(f.manifestPath, JSON.stringify(f.manifest));
  writeFileSync(resolve(f.root, f.textPath), 'Changed source bytes.');
  assert.throws(() => f.query({}), /integrity|unavailable|hash|SHA-256/);
});

test('source reader rejects unknown sources, paths, columns, ambiguous filters and excessive pages', t => {
  const f = fixture(t);
  for (const params of [{ sourceId: 'unknown' }, { sourceId: '--help' }, { tablePath: '../outside.csv' }, { tablePath: f.textPath },
    { tablePath: f.tablePath, sourceId: 's001' }, { tablePath: f.tablePath, columns: ['missing'] },
    { tablePath: f.tablePath, where: [{ column: 'missing', equals: 'x' }] }, { tablePath: f.tablePath, countBy: 'missing' },
    { tablePath: f.tablePath, columns: ['ambiguous,column'] }, { tablePath: f.tablePath, where: [{ column: 'a=b', equals: 'x' }] },
    { tablePath: f.tablePath, query: 'ambiguous' }, { where: [{ column: 'gene', equals: 'GPR137' }] },
    { limit: 11 }, { limit: 0 }, { offset: -1 }]) assert.throws(() => f.query(params), /source|path|CSV|column|table|limit|offset|query|filter/i, JSON.stringify(params));
});

test('public source reader is read-only and does not replace a current Paper Agent query or reply receipt', async t => {
  const f = fixture(t, project), tools = new Map(), handlers = new Map();
  bioproblemExtension({ registerTool: tool => tools.set(tool.name, tool), on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  const created = JSON.parse((await tools.get('bioproblem_create').execute('fixture', { question: 'Synthetic source reader state isolation' })).content[0].text);
  const path = resolve(project, '.bioproblem/workspaces', created.problemId, 'problem.json');
  t.after(() => { assert.equal(dirname(dirname(path)), resolve(project, '.bioproblem/workspaces')); rmSync(dirname(path), { recursive: true, force: true }); });
  const state = JSON.parse(readFileSync(path, 'utf8'));
  state.paperAgents = f.registered;
  writeFileSync(path, JSON.stringify(state));
  const before = readFileSync(path);
  const input = { problemId: created.problemId, paperAgentId: f.paperAgentId, query: 'factual', limit: 1 };
  assert.ok(tools.has('bioproblem_read_paper_source'));
  const output = await tools.get('bioproblem_read_paper_source').execute('fixture', input);
  await handlers.get('tool_result')({ toolName: 'bioproblem_read_paper_source', input, ...output, isError: false });
  assert.deepEqual(readFileSync(path), before);
  assert.equal(JSON.parse(output.content[0].text).matchCount, 1);
  assert.equal(state.evidence.length, 0);
  assert.equal(state.toolRuns.length, 0);
  assert.equal(state.paperAgents[0].paperQueries, undefined);
  const boundary = { outcome: 'completed', context: { contextMessages: [{ role: 'user', content: 'Synthetic request' },
    { role: 'toolResult', toolName: 'bioproblem_read_paper_source', content: output.content },
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Unbound scientific interpretation.' }] }] } };
  assert.equal(handlers.get('agent_before_settle')(boundary, { sessionManager: { getSessionFile: () => 'synthetic.jsonl' } })?.continue, true);
});
