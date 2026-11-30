import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parsePaperAgentManifest } from '../src/bioproblem/paper_agents/manifest.ts';
import { loadPaperAgentRegistration } from '../src/bioproblem/paper_agents/registry.ts';

const project = resolve(import.meta.dirname, '..');
const python = join(project, '.bioproblem', 'paper-prep-env', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const digest = value => createHash('sha256').update(value).digest('hex');
const base = { paperAgentId: 'pa_index', paperId: '10.1234/example', title: 'Example', version: '1.0.0' };

test('HTML documentation preserves prose and code as source-bound text while explicit attachments stay opaque', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = fixture(t), source = join(f.root, 'tutorial.html'), opaque = join(f.root, 'opaque.html');
  const html = '<html>\n<section id="interpretation">\n<p>Use multiple markers to interpret a cluster.</p>\n<pre>cluster(data)</pre>\n</section>\n</html>\n';
  writeFileSync(source, html); writeFileSync(opaque, '<html>Uninspected attachment</html>');
  const result = spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'index', source, opaque,
    '--attachment', opaque, '--output', '.bioproblem/papers/html', '--paper-id', base.paperId,
    '--title', base.title, '--source-url', 'https://example.org/tutorial', '--source-url', 'https://example.org/opaque'],
    { cwd: f.root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout), index = JSON.parse(readFileSync(join(f.root, output.path), 'utf8'));
  const main = index.sources.find(s => s.sourceId === index.mainSourceId);
  assert.equal(main.kind, 'text');
  assert.equal(index.sources.find(s => s.originalFilename === 'opaque.html').kind, 'attachment');
  assert.match(readFileSync(join(f.root, index.passages[0].path), 'utf8'), /Use multiple markers/);
  assert.match(readFileSync(join(f.root, index.passages[0].path), 'utf8'), /cluster\(data\)/);
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: output.sha256, status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, true);
});

function fixture(t) {
  const testRoot = join(project, '.bioproblem', 'test-runs');
  mkdirSync(testRoot, { recursive: true });
  const root = mkdtempSync(join(testRoot, 'source-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const papers = join(root, '.bioproblem', 'papers', 'example');
  const agent = join(root, '.bioproblem', 'paper-agents', base.paperAgentId);
  mkdirSync(papers, { recursive: true }); mkdirSync(agent, { recursive: true });
  const source = '.bioproblem/papers/example/source.txt';
  const readable = '.bioproblem/papers/example/paper.md';
  writeFileSync(join(root, source), 'A source passage.');
  writeFileSync(join(root, readable), 'A source passage.\n');
  const index = { schemaVersion: 1, format: 'bioproblem-source-index', paperId: base.paperId,
    status: 'source_indexed', semanticReview: 'not_performed',
    sources: [{ sourceId: 's001', path: source, sha256: digest('A source passage.'), kind: 'text' }],
    artifacts: [{ path: readable, sha256: digest('A source passage.\n') }],
    passages: [{ sourceId: 's001', locator: { type: 'text_lines', value: 'lines 1-1' },
      path: readable, startLine: 1, endLine: 1, textSha256: digest('A source passage.') }],
  };
  function save() {
    const bytes = JSON.stringify(index);
    writeFileSync(join(papers, 'source-index.json'), bytes);
    writeFileSync(join(agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: {
      path: '.bioproblem/papers/example/source-index.json', sha256: digest(bytes), status: 'source_indexed',
    } }));
  }
  save(); return { root, papers, agent, index, save };
}

test('source-indexed manifest is a resource capability without semantic review', () => {
  const manifest = { ...base, evidenceResource: { path: '.bioproblem/papers/example/source-index.json', sha256: 'a'.repeat(64), status: 'source_indexed' } };
  assert.deepEqual(parsePaperAgentManifest(manifest), manifest);
});

test('registry structurally verifies indexed files and never infers semantic review', t => {
  const f = fixture(t); const result = loadPaperAgentRegistration(f.root, base.paperAgentId);
  assert.equal(result.evidenceResourceReady, true);
  assert.equal(result.evidenceResourceAssurance, 'structurally_verified');
  writeFileSync(join(f.papers, 'source.txt'), 'Changed original source.');
  const changed = loadPaperAgentRegistration(f.root, base.paperAgentId);
  assert.equal(changed.evidenceResourceReady, false);
  assert.match(changed.evidenceResourceError, /SHA-256/);
});

test('registry rejects invalid indexed ranges, unknown source binding and fabricated review flag', t => {
  for (const mutate of [
    x => { x.passages[0].endLine = 100; },
    x => { x.passages[0].sourceId = 'missing'; },
    x => { x.semanticReview = 'reviewed'; },
    x => { x.passages[0].textSha256 = 'b'.repeat(64); },
    x => { x.sources[0].path = '../outside.txt'; },
    x => { x.sources[0].path = x.artifacts[0].path; },
  ]) {
    const f = fixture(t); mutate(f.index); f.save();
    assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, false);
  }
});

test('standalone verification and inspect reject inconsistent passage metadata and duplicate inventory identities', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = fixture(t); const original = JSON.stringify(f.index);
  const invoke = operation => spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), operation,
    '--index', join(f.papers, 'source-index.json'), '--project-root', f.root], { encoding: 'utf8', timeout: 30000 });
  assert.equal(invoke('verify-index').status, 0);
  for (const mutate of [
    x => { x.passages[0].textSha256 = '0'.repeat(64); },
    x => { x.passages[0].path = x.sources[0].path; },
    x => { x.passages[0].startLine = true; },
    x => { x.passages[0].startLine = 1.5; },
    x => { x.passages[0].endLine = 100; },
    x => { x.sources.push({ ...x.sources[0] }); },
    x => { x.artifacts.push({ ...x.artifacts[0] }); },
  ]) {
    const changed = JSON.parse(original); mutate(changed);
    writeFileSync(join(f.papers, 'source-index.json'), JSON.stringify(changed));
    for (const operation of ['verify-index', 'inspect']) {
      const result = invoke(operation);
      assert.notEqual(result.status, 0, `${operation} accepted ${JSON.stringify(changed)}: ${result.stdout}`);
    }
  }
});

test('legacy reviewed declaration is preserved but explicitly distinguished', t => {
  const f = fixture(t);
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: {
    path: '.bioproblem/papers/example/paper.md', sha256: digest('A source passage.\n'), status: 'reviewed',
  } }));
  const result = loadPaperAgentRegistration(f.root, base.paperAgentId);
  assert.equal(result.evidenceResourceReady, true);
  assert.equal(result.evidenceResourceAssurance, 'legacy_review_declared');
});

test('registry rejects nonexistent original locators, source rebinding and rehashed fabricated prose', t => {
  for (const mutate of [
    f => { f.index.passages[0].locator = { type: 'xml_path', value: '/article[1]/body[999]/p[1]' }; },
    f => { f.index.passages[0].locator = { type: 'text_lines', value: 'lines 99-100' }; },
    f => {
      const path = '.bioproblem/papers/example/another.txt';
      writeFileSync(join(f.root, path), 'Another source says something else.');
      f.index.sources.push({ sourceId: 's002', path, kind: 'text', sha256: digest('Another source says something else.') });
      f.index.passages[0].sourceId = 's002';
    },
    f => {
      writeFileSync(join(f.root, f.index.artifacts[0].path), 'Invented result.\n');
      f.index.artifacts[0].sha256 = digest('Invented result.\n');
      f.index.passages[0].textSha256 = digest('Invented result.');
    },
  ]) {
    const f = fixture(t);
    // Prime any successful verification cache, then change only declared mapping/text.
    assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, true);
    mutate(f); f.save();
    assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, false);
  }
});

test('helper directly indexes exact JATS, table cells and preserved attachments without reviewed flags or generated PDF', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = fixture(t);
  const source = join(f.root, 'source.xml');
  writeFileSync(source, '<article><front><article-meta><title-group><article-title>α Trial</article-title></title-group></article-meta></front><body><sec id="methods"><title>Methods</title><p id="p1">Dose <italic>α</italic> = 2 μM.</p><fig id="f1"><label>Figure 1</label><caption><p>A caption, not visual review.</p></caption></fig><table-wrap id="t1"><label>Table 1</label><table><tr><th>Gene</th><th>Value</th></tr><tr><td>A</td><td>0.02</td></tr></table></table-wrap></sec></body></article>');
  const table = join(f.root, 'data.csv'); writeFileSync(table, 'gene,value\nA,0.02\n');
  const opaque = join(f.root, 'image.bin'); writeFileSync(opaque, 'opaque source');
  const result = spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'index', source, table, opaque,
    '--output', '.bioproblem/papers/direct', '--paper-id', base.paperId, '--title', base.title], { cwd: f.root, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'source_indexed');
  const indexed = JSON.parse(readFileSync(join(f.root, output.path), 'utf8'));
  assert.equal(indexed.semanticReview, 'not_performed');
  assert.equal(indexed.sources.length, 3);
  assert.ok(indexed.passages.some(p => p.locator.type === 'xml_path' && p.locator.originalId === 'p1'));
  const readable = readFileSync(join(f.root, '.bioproblem/papers/direct/references/paper.md'), 'utf8');
  assert.match(readable, /Dose α = 2 μM/);
  assert.match(readable, /Table 1/);
  assert.match(readable, /A.*0\.02/);
  assert.equal(existsSync(join(f.root, '.bioproblem/papers/direct/jats-review.pdf')), false);
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: output.sha256, status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, true);
  // Resolve the generated XML locator against the original, rather than only
  // checking that its label looks like an XPath.
  const locate = spawnSync(python, ['-c', `import json,sys,xml.etree.ElementTree as E\ni=json.load(open(sys.argv[1],encoding='utf-8'));r=E.parse(sys.argv[2]).getroot()\nfor p in i['passages']:\n if p['locator']['type']=='xml_path':\n  q=p['locator']['value'].split('/',2)[-1];n=r.find(q);assert n is not None,p\n  if 'originalId' in p['locator']: assert n.get('id')==p['locator']['originalId']`, join(f.root, output.path), source], { encoding: 'utf8', timeout: 10000 });
  assert.equal(locate.status, 0, locate.stdout + locate.stderr);
  const before = readFileSync(join(f.root, output.path));
  const repeated = spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'index', source,
    '--output', '.bioproblem/papers/direct', '--paper-id', base.paperId, '--title', base.title], { cwd: f.root, encoding: 'utf8', timeout: 10000 });
  assert.notEqual(repeated.status, 0);
  assert.deepEqual(readFileSync(join(f.root, output.path)), before);
});

test('helper indexes source PDF pages and explicitly records blank/image-only pages', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = fixture(t); const source = join(f.root, 'source.pdf');
  const create = spawnSync(python, ['-c', "import pymupdf,sys;d=pymupdf.open();p=d.new_page();p.insert_text((50,50),'Methods: source PDF passage.');d.new_page();d.save(sys.argv[1])", source], { encoding: 'utf8', timeout: 10000 });
  assert.equal(create.status, 0, create.stderr);
  const result = spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'index', source,
    '--output', '.bioproblem/papers/pdf', '--paper-id', base.paperId, '--title', base.title], { cwd: f.root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout);
  const indexed = JSON.parse(readFileSync(join(f.root, output.path), 'utf8'));
  assert.equal(indexed.sources[0].pageCount, 2);
  assert.deepEqual(indexed.sources[0].pagesWithoutText, [2]);
  assert.equal(indexed.passages[0].locator.page, 1);
  assert.equal(indexed.sources[0].semanticReview, 'not_performed');
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: output.sha256, status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, true);
  indexed.passages[0].locator.page = 99;
  indexed.passages[0].locator.value = 'source PDF page 99';
  const bytes = JSON.stringify(indexed);
  writeFileSync(join(f.root, output.path), bytes);
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: digest(bytes), status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, false);
});

test('helper refuses abstract-only XML and paths outside the paper package tree', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = fixture(t); const source = join(f.root, 'abstract.xml');
  writeFileSync(source, '<article><front><article-meta><abstract><p>Abstract only.</p></abstract></article-meta></front></article>');
  for (const output of ['.bioproblem/papers/abstract', '../outside']) {
    const result = spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'index', source,
      '--output', output, '--paper-id', base.paperId, '--title', base.title], { cwd: f.root, encoding: 'utf8', timeout: 30000 });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, output.includes('outside') ? /new directory inside/ : /lacks an article body/);
  }
});

test('namespaced JATS resolves by explicit local-name ordinals and marks merged table cells', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = fixture(t); const source = join(f.root, 'namespaced.xml');
  writeFileSync(source, '<article xmlns="urn:example:jats"><body><sec id="methods"><title>Methods</title><p id="p1">Namespaced source text.</p><table><tr><td rowspan="2">A</td><td>0.2</td></tr><tr><td>0.3</td></tr></table></sec></body></article>');
  const result = spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'index', source,
    '--output', '.bioproblem/papers/namespaced', '--paper-id', base.paperId, '--title', base.title], { cwd: f.root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout); const indexed = JSON.parse(readFileSync(join(f.root, output.path), 'utf8'));
  assert.ok(indexed.passages.every(p => p.locator.namespaceUri === 'urn:example:jats' && p.locator.pathSyntax === 'local_name_ordinal'));
  assert.ok(indexed.passages.some(p => p.locator.limitations?.includes('row_or_column_spans_not_expanded')));
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: output.sha256, status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, true);
  indexed.passages[0].locator.namespaceUri = 'urn:wrong';
  const bytes = JSON.stringify(indexed); writeFileSync(join(f.root, output.path), bytes);
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: digest(bytes), status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, false);
});

test('main source must be readable; source URLs remain bound to inputs; rehashed table cells are rejected', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = fixture(t); const main = join(f.root, 'z-main.txt'); const data = join(f.root, 'a-table.csv');
  writeFileSync(main, 'Main article text.'); writeFileSync(data, 'gene,value\nA,0.02\n');
  const args = [join(project, 'scripts/prepare_paper_sources.py'), 'index', main, data,
    '--output', '.bioproblem/papers/table', '--paper-id', base.paperId, '--title', base.title,
    '--source-url', 'https://example.org/main', '--source-url', 'https://example.org/table'];
  const result = spawnSync(python, args, { cwd: f.root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout); const indexed = JSON.parse(readFileSync(join(f.root, output.path), 'utf8'));
  assert.equal(indexed.sources.find(s => s.originalFilename === 'z-main.txt').sourceUrl, 'https://example.org/main');
  assert.equal(indexed.sources.find(s => s.originalFilename === 'a-table.csv').sourceUrl, 'https://example.org/table');
  const mainSource = indexed.sources.find(s => s.sourceId === indexed.mainSourceId);
  assert.equal(mainSource.originalFilename, 'z-main.txt');
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: output.sha256, status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, true);
  const exported = indexed.artifacts.find(a => a.path.endsWith('.csv'));
  writeFileSync(join(f.root, exported.path), 'gene,value\nA,99\n'); exported.sha256 = digest('gene,value\nA,99\n');
  const bytes = JSON.stringify(indexed); writeFileSync(join(f.root, output.path), bytes);
  writeFileSync(join(f.agent, 'manifest.json'), JSON.stringify({ ...base, evidenceResource: { path: output.path, sha256: digest(bytes), status: output.status } }));
  assert.equal(loadPaperAgentRegistration(f.root, base.paperAgentId).evidenceResourceReady, false);
  writeFileSync(main, '');
  args[args.indexOf('--output') + 1] = '.bioproblem/papers/empty-main';
  const missing = spawnSync(python, args, { cwd: f.root, encoding: 'utf8', timeout: 30000 });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /main source must provide readable article text/);
});

function buildInspectionFixture(t, text = 'Main article text.', tableFile) {
  const f = fixture(t); const main = join(f.root, 'article.txt');
  writeFileSync(main, text);
  const inputs = [main];
  if (tableFile) { const table = join(f.root, 'source.csv'); copyFileSync(tableFile, table); inputs.push(table); }
  const result = spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'index', ...inputs,
    '--output', '.bioproblem/papers/inspect', '--paper-id', base.paperId, '--title', base.title], { cwd: f.root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout); const indexPath = join(f.root, output.path);
  const index = JSON.parse(readFileSync(indexPath, 'utf8'));
  function inspect(...args) {
    return spawnSync(python, [join(project, 'scripts/prepare_paper_sources.py'), 'inspect', '--index', indexPath,
      '--project-root', f.root, ...args], { cwd: f.root, encoding: 'utf8', timeout: 30000 });
  }
  return { ...f, indexPath, index, inspect };
}

test('inspect bounds passage text and preserves exact source/reading provenance without changing files', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = buildInspectionFixture(t, 'A'.repeat(2050) + '\n' + Array.from({ length: 82 }, (_, i) => `source line ${i}`).join('\n'));
  const before = digest(readFileSync(f.indexPath));
  const result = f.inspect('--query', 'AAAA', '--limit', '1');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.kind, 'passages'); assert.equal(data.matchCount, 1); assert.equal(data.returnedCount, 1);
  assert.equal(data.items[0].text.length, 2000); assert.equal(data.items[0].textTruncated, true);
  assert.equal(data.truncated, true); assert.equal(data.items[0].originalLocator.type, 'text_lines');
  assert.equal(data.items[0].sourceSha256, f.index.sources[0].sha256);
  assert.equal(data.items[0].textSha256, f.index.passages[0].textSha256);
  assert.equal(data.items[0].readingStartLine, f.index.passages[0].startLine);
  assert.equal(data.indexSha256, before); assert.equal(digest(readFileSync(f.indexPath)), before);
  const page = f.inspect('--query', 'source line', '--limit', '1', '--offset', '1');
  assert.equal(page.status, 0, page.stderr); const paged = JSON.parse(page.stdout);
  assert.equal(paged.matchCount, 2); assert.equal(paged.returnedCount, 1); assert.equal(paged.hasMore, false);
  for (const args of [['--source-id', 'unknown'], ['--limit', '11'], ['--offset', '-1'], ['--where', 'x=y']]) {
    assert.notEqual(f.inspect(...args).status, 0);
  }
});

test('a late exact match is visible and Unicode passage windows recover the unchanged source', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const needle = 'EXACT-LATE-MATCH';
  const text = '背景α🧬'.repeat(900) + needle + '后续结果'.repeat(700);
  const f = buildInspectionFixture(t, text);
  const before = digest(readFileSync(f.indexPath));
  const response = f.inspect('--query', needle, '--limit', '1');
  assert.equal(response.status, 0, response.stderr);
  const data = JSON.parse(response.stdout), item = data.items[0];
  assert.ok(item.text.includes(needle));
  assert.equal(item.queryMatchInView, true);
  assert.ok(item.textStartChar > 2000);
  assert.equal(item.textSha256, digest(text));
  assert.equal(item.excerptSha256, digest(item.text));
  const codepoints = Array.from(text);
  assert.equal(item.text, codepoints.slice(item.textStartChar, item.textEndChar).join(''));
  let recovered = '', position = 0;
  do {
    const page = f.inspect('--query', '', '--limit', '1', '--text-offset', String(position));
    assert.equal(page.status, 0, page.stderr);
    const window = JSON.parse(page.stdout).items[0];
    assert.equal(window.textStartChar, position);
    assert.equal(window.textSha256, digest(text));
    recovered += window.text;
    position = window.textEndChar;
    if (!window.hasMoreText) break;
  } while (position < codepoints.length);
  assert.equal(recovered, text);
  assert.equal(digest(readFileSync(f.indexPath)), before);
});

test('text windows require passage mode and distinguish query presence from an explicit prefix view', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = buildInspectionFixture(t, 'A'.repeat(2600) + 'TAIL-QUERY');
  const response = f.inspect('--query', 'TAIL-QUERY', '--text-offset', '0');
  assert.equal(response.status, 0, response.stderr);
  const item = JSON.parse(response.stdout).items[0];
  assert.equal(item.queryMatchInView, false);
  assert.equal(item.hasMoreText, true);
  for (const args of [['--text-offset', '0'], ['--query', '', '--text-offset', '-1'],
    ['--query', 'A'.repeat(2001)]]) assert.notEqual(f.inspect(...args).status, 0);
  const beyond = f.inspect('--query', '', '--text-offset', '99999');
  assert.equal(beyond.status, 0, beyond.stderr);
  const empty = JSON.parse(beyond.stdout).items[0];
  assert.equal(empty.text, '');
  assert.equal(empty.textStartChar, empty.textCharCount);
  assert.equal(empty.hasMoreText, false);
});

function syntheticCountFixture(t) {
  const directory = mkdtempSync(join(project, '.bioproblem/test-runs/count-table-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'synthetic.csv');
  const rows = ['source_excel_row,gene.symbol,typeId,tissues_name,Source'];
  for (const type of ['eqtl', 'distance', 'fpred']) {
    for (let i = 0; i < 10; i++) rows.push(`${rows.length + 1},GENE1,${type},tissue${i},synthetic`);
  }
  writeFileSync(path, rows.join('\n') + '\n');
  return buildInspectionFixture(t, 'Synthetic article text.', path);
}

test('inspect default inventory discovers registered tables with bounded flat pagination', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = syntheticCountFixture(t);
  const first = f.inspect('--limit', '2');
  assert.equal(first.status, 0, first.stderr); const data = JSON.parse(first.stdout);
  assert.equal(data.kind, 'inventory'); assert.equal(data.sourceCount, 2); assert.equal(data.csvArtifactCount, 1);
  assert.equal(data.matchCount, 3); assert.equal(data.returnedCount, 2); assert.equal(data.hasMore, true);
  assert.ok(data.items.every(item => item.entryType === 'source' && item.sourceSha256 && !('text' in item)));
  const second = f.inspect('--limit', '2', '--offset', '2');
  assert.equal(second.status, 0, second.stderr); const page = JSON.parse(second.stdout);
  assert.equal(page.returnedCount, 1); assert.equal(page.hasMore, false);
  const table = page.items[0]; assert.equal(table.entryType, 'table');
  assert.equal(table.artifactSha256, f.index.artifacts.find(a => a.path === table.artifactPath).sha256);
  const filtered = f.inspect('--source-id', table.sourceId);
  assert.equal(filtered.status, 0, filtered.stderr); const sourcePage = JSON.parse(filtered.stdout);
  assert.equal(sourcePage.sourceCount, 1); assert.equal(sourcePage.csvArtifactCount, 1); assert.equal(sourcePage.matchCount, 2);
  const rows = f.inspect('--table-path', table.artifactPath, '--where', 'gene.symbol=GENE1', '--limit', '1');
  assert.equal(rows.status, 0, rows.stderr); assert.equal(JSON.parse(rows.stdout).matchCount, 30);
  const allText = f.inspect('--query', '');
  assert.equal(allText.status, 0, allText.stderr); assert.equal(JSON.parse(allText.stdout).kind, 'passages');
});

test('inspect synthetic table rows returns complete 10/10/10 group counts independently of row limit', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const f = syntheticCountFixture(t);
  const table = f.index.artifacts.find(a => a.path.endsWith('.csv'));
  const result = f.inspect('--table-path', table.path, '--where', 'gene.symbol=GENE1', '--columns', 'source_excel_row,gene.symbol,typeId,tissues_name', '--count-by', 'typeId', '--limit', '2');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.matchCount, 30); assert.equal(data.returnedCount, 2); assert.equal(data.truncated, true);
  assert.deepEqual(Object.fromEntries(data.groupCounts.map(g => [g.value, g.count])), { eqtl: 10, distance: 10, fpred: 10 });
  assert.equal(data.totalGroupCount, 3);
  assert.equal(data.sourceSha256, digest(readFileSync(join(f.root, 'source.csv'))));
  assert.equal(data.artifactSha256, table.sha256);
  assert.ok(data.columns.includes('Source')); assert.ok(data.rows.every(row => typeof row.values.source_excel_row === 'string' && row.recordNumber >= 2));
  assert.ok(data.rows.every(row => row.sourceExcelRow === row.values.source_excel_row));
  const filtered = f.inspect('--table-path', table.path, '--where', 'gene.symbol=GENE1', '--where', 'typeId=eqtl', '--count-by', 'tissues_name');
  assert.equal(filtered.status, 0, filtered.stderr); assert.equal(JSON.parse(filtered.stdout).matchCount, 10);
  for (const args of [['--table-path', '.bioproblem/papers/inspect/missing.csv'], ['--table-path', table.path, '--where', 'absent=x'],
    ['--table-path', table.path, '--columns', 'missing'], ['--table-path', table.path, '--count-by', 'missing'], ['--table-path', table.path, '--query', 'gene']]) {
    assert.notEqual(f.inspect(...args).status, 0);
  }
  writeFileSync(join(f.root, table.path), 'source_excel_row,gene.symbol,typeId\n1,GENE1,eqtl\n');
  assert.notEqual(f.inspect('--table-path', table.path).status, 0);
});

test('inspect preserves equals and CSV multiline values and rejects more than fifty groups', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const raw = fixture(t); const table = join(raw.root, 'values.csv');
  writeFileSync(table, 'key,value\n"a=b","first\nsecond"\n' + Array.from({ length: 50 }, (_, i) => `${i},${i}`).join('\n') + '\n');
  const f = buildInspectionFixture(t, 'Article text.', table); const exported = f.index.artifacts.find(a => a.path.endsWith('.csv')).path;
  const selected = f.inspect('--table-path', exported, '--where', 'key=a=b');
  assert.equal(selected.status, 0, selected.stderr); const data = JSON.parse(selected.stdout);
  assert.equal(data.matchCount, 1); assert.equal(data.rows[0].values.value, 'first\nsecond');
  assert.equal(data.rows[0].recordNumber, 2); assert.equal(data.rows[0].physicalLineStart, 2); assert.equal(data.rows[0].physicalLineEnd, 3);
  const groups = f.inspect('--table-path', exported, '--count-by', 'key');
  assert.notEqual(groups.status, 0); assert.match(groups.stderr, /50/);
});

test('inspect rejects ambiguous headers, ragged rows and oversized UTF-8 output without clipping cell values', { skip: !existsSync(python) && 'paper preparation environment unavailable' }, t => {
  const raw = fixture(t); const table = join(raw.root, 'values.csv');
  for (const content of ['key,key\na,b\n', ',value\na,b\n']) {
    writeFileSync(table, content);
    const f = buildInspectionFixture(t, 'Article text.', table);
    const exported = f.index.artifacts.find(a => a.path.endsWith('.csv')).path;
    const result = f.inspect('--table-path', exported);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /nonempty and unique/);
  }
  writeFileSync(table, 'key,value\na,b\n');
  const f = buildInspectionFixture(t, 'Article text.', table);
  const source = f.index.sources.find(s => s.kind === 'table');
  const artifact = f.index.artifacts.find(a => a.path.endsWith('.csv'));
  // Keep the declared bytes internally consistent to exercise the row parser,
  // rather than merely triggering the preceding integrity check.
  function replaceTable(content) {
    writeFileSync(join(f.root, source.path), content); source.sha256 = digest(content);
    writeFileSync(join(f.root, artifact.path), content); artifact.sha256 = digest(content);
    writeFileSync(f.indexPath, JSON.stringify(f.index));
  }
  replaceTable('key,value\na,b,extra\n');
  let result = f.inspect('--table-path', artifact.path);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /row length/);
  replaceTable('key,value\nrow,' + '中'.repeat(23000) + '\n');
  result = f.inspect('--table-path', artifact.path);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /65536 UTF-8 bytes/);
  result = f.inspect('--table-path', artifact.path, '--columns', 'key');
  assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(result.stdout).rows[0].values, { key: 'row' });
});
