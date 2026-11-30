import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { projectLargeToolResults } from '../src/bioproblem/context_projection.ts';
import bioproblemExtension from '../src/bioproblem/extension.ts';

const project = resolve(import.meta.dirname, '..');
const large = 'Synthetic raw observation with no scientific interpretation.\n'.repeat(700);
function fixture(t) {
  const parent = resolve(project, '.bioproblem/test-runs/context-projection-fixtures');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(resolve(parent, 'case-'));
  t.after(() => { assert.equal(dirname(root), parent); rmSync(root, { recursive: true, force: true }); });
  return { root, cwd: root, sessionFile: resolve(root, 'canonical.jsonl') };
}
function pair(id, name = 'read', args = { path: 'public-data/table.csv' }, extra = {}) {
  return [{ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] },
    { role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text: large }], isError: false, ...extra }];
}
const recent = () => Array.from({ length: 8 }, (_, i) => pair(`latest-${i}`, 'read', { path: 'public-data/small.csv' },
  { content: [{ type: 'text', text: 'Small unmodified output.' }] })).flat();

test('context projection preserves small results and archives exact large payload without mutating canonical input', t => {
  const options = fixture(t);
  const messages = [...pair('old', 'bash', { command: 'python inspect_public_data.py' },
    { details: { fullOutputPath: 'native-output.log', truncation: { truncated: true } } }), ...recent()];
  const original = structuredClone(messages);
  const output = projectLargeToolResults(messages, options);
  assert.deepEqual(messages, original);
  assert.deepEqual(output.slice(2), original.slice(2));
  assert.match(output[1].content[0].text, /omitted from model context/);
  assert.ok(output[1].content[0].text.length < large.length / 3);
  const directory = resolve(options.root, '.bioproblem/context-output');
  const files = readdirSync(directory).filter(name => name.endsWith('.json'));
  assert.equal(files.length, 1);
  const bytes = readFileSync(resolve(directory, files[0]));
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(files[0], `${digest}.json`);
  const archive = JSON.parse(bytes);
  assert.deepEqual(archive.result, original[1]);
  assert.deepEqual(archive.call, original[0].content[0]);
  assert.equal(archive.sessionFile, options.sessionFile);
  assert.equal(readFileSync(archive.payloadPath, 'utf8'), large);
  assert.equal(createHash('sha256').update(readFileSync(archive.payloadPath)).digest('hex'), archive.payloadSha256);
  assert.match(output[1].content[0].text, new RegExp(digest));
  assert.ok(output[1].content[0].text.includes(resolve(directory, files[0])));
  assert.deepEqual(projectLargeToolResults(messages, options), output);
  assert.equal(readdirSync(directory).length, 2);
  t.diagnostic(`Synthetic stale output characters: original=${large.length}, projected=${output[1].content[0].text.length}; no live token measurement.`);
});

test('appending turns never changes a previously projected prefix, including a new large result', t => {
  const options = fixture(t);
  const first = pair('large-now');
  const prefix = projectLargeToolResults(first, options);
  assert.match(prefix[1].content[0].text, /omitted from model context/);
  const later = projectLargeToolResults([...first, ...recent(), ...pair('another-large')], options);
  assert.deepEqual(later.slice(0, first.length), prefix);
});

test('instruction reads, credential paths, error/image results and ProblemUnderstander tools are never projected', t => {
  const options = fixture(t);
  const cases = [
    pair('workflow', 'read', { path: '.pi/skills/problem-understander-workflow/WORKFLOW_REFERENCE.md' }),
    pair('agents', 'read', { path: 'AGENTS.md' }), pair('skill', 'read', { path: 'elsewhere/SKILL.md' }),
    pair('env', 'read', { path: '.env' }), pair('auth', 'read', { path: 'config/auth.json' }),
    pair('models', 'read', { path: 'config/models.json' }),
    pair('instruction-shell', 'bash', { command: 'cat .pi/skills/problem-understander-workflow/SKILL.md' }),
    pair('credentials-shell', 'powershell', { command: 'Get-Content config/auth.json' }),
    pair('error', 'bash', { command: 'failed command' }, { isError: true }),
    pair('image', 'read', { path: 'source.png' }, { content: [{ type: 'text', text: large }, { type: 'image', data: 'x', mimeType: 'image/png' }] }),
    pair('facts', 'read', { path: '.bioproblem/workspaces/any/problem.json' }),
    pair('bioproblem', 'bioproblem_read', { problemId: 'synthetic' }),
    pair('unknown', 'read', {}),
  ].flat();
  const messages = [{ role: 'system', content: large }, { role: 'user', content: large }, ...cases,
    { role: 'assistant', content: [{ type: 'text', text: large }] }, ...recent()];
  assert.deepEqual(projectLargeToolResults(messages, options), messages);
});

test('projection preserves file and line metadata, and leaves results intact if archive integrity fails', t => {
  const options = fixture(t);
  const messages = [...pair('range', 'read', { path: 'public-data/table.csv', offset: 100, limit: 1200 }), ...recent()];
  const projected = projectLargeToolResults(messages, options);
  const directory = resolve(options.root, '.bioproblem/context-output');
  const archivePath = resolve(directory, readdirSync(directory).find(name => name.endsWith('.json')));
  const archive = JSON.parse(readFileSync(archivePath, 'utf8'));
  assert.deepEqual(archive.call.arguments, { path: 'public-data/table.csv', offset: 100, limit: 1200 });
  assert.match(projected[1].content[0].text, /offset=100/);
  assert.match(projected[1].content[0].text, /public-data/);
  writeFileSync(archivePath, 'Corrupted archive');
  assert.deepEqual(projectLargeToolResults(messages, options), messages);
  writeFileSync(archivePath, JSON.stringify(archive, null, 2) + '\n');
  writeFileSync(archive.payloadPath, 'Corrupted payload');
  assert.deepEqual(projectLargeToolResults(messages, options), messages);
});

test('credential assignments in neutral tool output are left intact without creating archives', t => {
  const options = fixture(t);
  const cases = ['password=synthetic', 'access_token=synthetic', '"password": "synthetic"',
    '"access_token": "synthetic"', '"api_key": "synthetic"', "'authorization': 'synthetic'"];
  for (const [index, assignment] of cases.entries()) {
    const messages = [...pair(`credential-${index}`, 'bash', { command: 'python inspect.py' },
      { content: [{ type: 'text', text: `${large}\n${assignment}` }] }), ...recent()];
    assert.deepEqual(projectLargeToolResults(messages, options), messages);
  }
  assert.equal(existsSync(resolve(options.root, '.bioproblem/context-output')), false);
});

test('missing session provenance or original call leaves oversized results unchanged', t => {
  const options = fixture(t);
  const messages = [...pair('old'), ...recent()];
  assert.deepEqual(projectLargeToolResults(messages, { ...options, sessionFile: undefined }), messages);
  assert.deepEqual(projectLargeToolResults(messages.slice(1), options), messages.slice(1));
});

test('an unavailable archive directory leaves oversized results unchanged', t => {
  const options = fixture(t);
  writeFileSync(resolve(options.root, '.bioproblem'), 'Synthetic file blocking archive directory creation.');
  const messages = [...pair('old'), ...recent()];
  assert.deepEqual(projectLargeToolResults(messages, options), messages);
});

test('extension installs native context projection without altering protected user messages', () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  assert.equal(typeof handlers.get('context'), 'function');
  const messages = [{ role: 'user', content: large }];
  const output = handlers.get('context')({ messages }, { cwd: project, sessionManager: { getSessionFile: () => undefined } });
  assert.deepEqual(output.messages, messages);
});

function databasePair() {
  const payload = {
    toolRunId: 'run_synthetic', status: 'ok', operation: 'europepmc_fulltext_search',
    sourceUrl: 'https://example.invalid/search', observedAt: '2026-11-15T00:00:00Z',
    query: { term: 'synthetic research', maxResults: 3 }, scopeNote: 'Candidates require source review.',
    data: { hitCount: 100, returned: 3, results: Array.from({ length: 3 }, (_, p) => ({
      pmcid: `PMC${p}`, title: `Synthetic candidate ${p}`, fullTextStatus: 'scanned',
      matches: Array.from({ length: 5 }, (_, i) => ({
        locator: `Results paragraph ${p}-${i}`, matchTerms: ['synthetic'],
        passage: `Exact complete passage ${p}-${i}: ` + 'synthetic content '.repeat(100),
      })),
    })) },
  };
  return { payload, messages: pair('database', 'bio_database_query',
    { operation: payload.operation, problemId: 'synthetic' },
    { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], details: { toolRunId: payload.toolRunId } }) };
}

test('database index retains every candidate, locator and binding while full passages stay recoverable', t => {
  const options = fixture(t), { payload, messages } = databasePair();
  const before = structuredClone(messages);
  const output = projectLargeToolResults(messages, options);
  assert.deepEqual(messages, before);
  assert.deepEqual(output[1].details, before[1].details);
  const index = JSON.parse(output[1].content[0].text);
  for (const key of ['toolRunId', 'status', 'operation', 'sourceUrl', 'observedAt', 'query', 'scopeNote']) {
    assert.deepEqual(index[key], payload[key]);
  }
  assert.equal(index.data.hitCount, 100);
  assert.equal(index.data.results.length, 3);
  for (const [i, paper] of index.data.results.entries()) {
    assert.equal(paper.pmcid, payload.data.results[i].pmcid);
    assert.equal(paper.title, payload.data.results[i].title);
    assert.deepEqual(paper.matches.map(x => x.locator), payload.data.results[i].matches.map(x => x.locator));
    assert.deepEqual(paper.matches.map(x => x.matchTerms), payload.data.results[i].matches.map(x => x.matchTerms));
    assert.equal(paper.matches[0].passagePreview, payload.data.results[i].matches[0].passage.slice(0, 240));
  }
  assert.deepEqual(JSON.parse(readFileSync(index.contextView.fullResultPath, 'utf8')), payload);
  assert.match(index.contextView.instruction, /Read the relevant full passages/);
  assert.ok(output[1].content[0].text.length < before[1].content[0].text.length / 3);
  assert.deepEqual(projectLargeToolResults([...messages, ...recent()], options).slice(0, 2), output);
});

test('database errors, other operations and unknown result shapes stay unchanged', t => {
  const options = fixture(t);
  for (const variant of ['error', 'other-operation', 'unknown-match']) {
    const { messages, payload } = databasePair();
    if (variant === 'error') messages[1].isError = true;
    if (variant === 'other-operation') messages[0].content[0].arguments.operation = 'pathway';
    if (variant === 'unknown-match') {
      delete payload.data.results[0].matches[0].passage;
      messages[1].content[0].text = JSON.stringify(payload);
    }
    assert.deepEqual(projectLargeToolResults(messages, options), messages);
  }
});

test('corrupt database archive keeps the complete original result in model context', t => {
  const options = fixture(t), { messages } = databasePair();
  const first = projectLargeToolResults(messages, options);
  const index = JSON.parse(first[1].content[0].text);
  writeFileSync(index.contextView.fullResultPath, 'Corrupted payload');
  assert.deepEqual(projectLargeToolResults(messages, options), messages);
});
