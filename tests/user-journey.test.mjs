// Protocol integration test. The loopback server scripts model responses; it does not evaluate a model's scientific reasoning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import { ProjectTrustStore } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/trust-manager.js';
import { createInterface } from 'node:readline';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { launchOptions, projectRoot } from '../scripts/launch.mjs';

test('installed CLI and Web continue the same research problem across contexts and processes', { timeout: 120000 }, async t => {
  const agentDir = mkdtempSync(resolve(tmpdir(), 'problemunderstander-journey-'));
  const observed = [], calls = [], children = [];
  let problemId, claimId, round = 0, step = 0, prepared, responseError, childRequests = 0;
  const prompts = [
    'Synthetic test input. I study gene expression in human fibroblasts. No measurements are available. Clarify the evidence gap.',
    'Synthetic test input. Change the species to mouse fibroblasts. Clarify the evidence gap.',
  ];
  const statement = () => ({ claimId, use: 'evidence_gap', text: 'Measurements have not been supplied. The current materials do not establish the expression difference.',
    review: { rationale: 'The reply states the current knowledge gap without implying a biological result.', sourceChecks: [] } });
  const call = (name, args) => { calls.push(name); return { name, args }; };
  const server = createServer(async (req, res) => {
    try {
      let raw = ''; for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      assert.equal(req.url, '/v1/chat/completions');
      function respond(action) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = action.name ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${calls.length}_${childRequests}`, type: 'function', function: { name: action.name, arguments: JSON.stringify(action.args) } }] } : { role: 'assistant', content: action.text };
        const frame = (delta, finish_reason) => ({ id: 'synthetic', object: 'chat.completion.chunk', created: 1, model: 'synthetic', choices: [{ index: 0, delta, finish_reason }] });
        res.write(`data: ${JSON.stringify(frame(delta, null))}\n\n`);
        res.end(`data: ${JSON.stringify(frame({}, action.name ? 'tool_calls' : 'stop'))}\n\ndata: [DONE]\n\n`);
      }
      if (JSON.stringify(body.messages.find(m => m.role === 'user')?.content).includes('PROBLEM_UNDERSTANDER_CHILD_TEST')) {
        childRequests++;
        assert.ok(body.tools.some(tool => tool.function.name === 'bioproblem_read_paper_source'));
        assert.ok(childRequests <= 2, 'Child must finish without a retry loop');
        const value = { paper_id: 'package:synthetic-installation', claim_ids: [], recorded_evidence_ids: [], evidence_status: 'package_incomplete',
          claim_results: [], method_review: { status: 'not_requested' }, tool_runs: [], limitations: ['Synthetic integration test; no paper supplied.'] };
        if (!body.messages.some(m => m.role === 'tool')) respond({ name: 'structured_output', args: { value } });
        else respond({ text: JSON.stringify(value) });
        return;
      }
      assert.ok(body.tools.some(tool => tool.function.name === 'bioproblem_create'));
      observed.push(body.messages);
      const previous = body.messages.filter(m => m.role === 'tool').at(-1);
      if (previous && ['bioproblem_create', 'bioproblem_create_claim', 'bioproblem_prepare_reply'].includes(calls.at(-1))) {
        const value = JSON.parse(typeof previous.content === 'string' ? previous.content : previous.content.map(x => x.text || '').join(''));
        if (calls.at(-1) === 'bioproblem_create') problemId = value.problemId;
        if (calls.at(-1) === 'bioproblem_create_claim') claimId = value.claimId;
        if (calls.at(-1) === 'bioproblem_prepare_reply') prepared = value.renderedText;
      }
      let action;
      const prefix = round === 0 ? [
        () => call('bioproblem_create', { question: prompts[0], entities: ['gene expression'], contextFacts: [{ key: 'species', value: 'human', source: 'user' }] }),
        () => call('read', { path: '.pi/skills/problem-understander-workflow/SKILL.md' }),
        () => call('bash', { command: '"$BIOPROBLEM_PYTHON" -c "import requests; print(\'preparation-python-ready\')"', timeout: 10 }),
        () => call('subagent', { agent: 'paper-agent', async: false, task: 'BIOPROBLEM_INTERNAL_SUBTASK: paper-agent\nMODE: build_review\nPROBLEM_UNDERSTANDER_CHILD_TEST\nSynthetic test input. No source package was supplied. Return package_incomplete using structured_output. Do not search for sources.' }),
        () => call('bioproblem_create_claim', { problemId, text: 'The expression difference is not established by current measurements.' }),
      ] : round === 1 ? [
        () => call('bioproblem_read', { problemId, view: 'summary' }),
        () => call('bioproblem_update_context', { problemId, facts: [{ key: 'species', value: 'mouse', source: 'user' }] }),
      ] : [() => call('bioproblem_read', { problemId, view: 'summary' })];
      const stages = [...prefix,
        () => call('bioproblem_prepare_reply', { problemId, contextVersion: round === 0 ? 1 : 2, statements: [statement()],
          deliverables: [{ id: 'gap', requestQuote: 'Clarify the evidence gap.' }],
          deliveryReview: [{ deliverableId: 'gap', request: 'Clarify the evidence gap.', status: 'blocked', statementIndexes: [0],
            responseExcerpt: '现有材料尚不足以判断：The expression difference is not established by current measurements.。',
            reason: 'Measurements are unavailable.' }] }),
      ];
      if (step < stages.length) action = stages[step++]();
      else { assert.ok(prepared); action = { text: prepared }; step++; }
      assert.ok(step <= stages.length + 1, 'Unexpected reply repair or duplicate work');
      respond(action);
    } catch (error) { responseError = error; res.writeHead(500); res.end('Synthetic protocol failure'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  writeFileSync(resolve(agentDir, 'models.json'), JSON.stringify({ providers: { journey: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'synthetic-local-only',
    models: [{ id: 'synthetic', name: 'Synthetic protocol test', reasoning: false, input: ['text'], contextWindow: 200000, maxTokens: 4096 }],
  } } }));
  t.after(async () => {
    for (const child of children) if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else child.kill();
      await exited;
    }
    await new Promise(resolve => server.close(resolve));
    rmSync(agentDir, { recursive: true, force: true });
    if (problemId && /^bp_[a-f0-9]{32}$/.test(problemId)) rmSync(resolve(projectRoot, '.bioproblem/workspaces', problemId), { recursive: true, force: true });
  });
  function client() {
    const spec = launchOptions('pi', ['--approve', '--mode', 'rpc', '--no-session', '--provider', 'journey', '--model', 'synthetic'], projectRoot, { ...process.env, PI_CODING_AGENT_DIR: agentDir });
    const child = spawn(spec.command, spec.args, { ...spec.options, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    children.push(child); let stderr = '';
    child.stderr.on('data', data => stderr += data);
    const lines = createInterface({ input: child.stdout });
    return async prompt => {
      step = 0; prepared = undefined;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { lines.off('line', onLine); reject(Error(`CLI journey timeout: ${responseError?.message || stderr}`)); }, 25000);
        function onLine(line) {
          let event; try { event = JSON.parse(line); } catch { return; }
          if (event.type === 'tool_execution_end' && event.isError) { clearTimeout(timer); lines.off('line', onLine); reject(Error(JSON.stringify(event.result))); }
          if (event.type === 'agent_end') { clearTimeout(timer); lines.off('line', onLine); resolve(); }
        }
        lines.on('line', onLine);
        child.stdin.write(JSON.stringify({ type: 'prompt', message: prompt }) + '\n');
      });
      assert.ifError(responseError);
      assert.ok(prepared, 'Final reply must be prepared by the real ProblemUnderstander extension');
    };
  }
  const first = client();
  await first(prompts[0]); round = 1;
  await first(prompts[1]); round = 2;
  await client()(`Synthetic test input. Resume research problem ${problemId}. Clarify the evidence gap.`);
  round = 3; step = 0; prepared = undefined;
  new ProjectTrustStore(agentDir).set(projectRoot, true);
  writeFileSync(resolve(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'journey', defaultModel: 'synthetic' }));
  const portServer = createServer();
  await new Promise(resolve => portServer.listen(0, '127.0.0.1', resolve));
  const port = portServer.address().port;
  await new Promise(resolve => portServer.close(resolve));
  const webSpec = launchOptions('web', ['--no-browser', '--data-dir', resolve(agentDir, 'web')], projectRoot,
    { ...process.env, PI_CODING_AGENT_DIR: agentDir, PROBLEM_UNDERSTANDER_PORT: String(port) });
  const web = spawn(webSpec.command, webSpec.args, { ...webSpec.options, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.push(web); let webLog = '';
  web.stdout.on('data', data => webLog += data); web.stderr.on('data', data => webLog += data);
  for (let i = 0; i < 100; i++) {
    try { const response = await fetch(`http://127.0.0.1:${port}/api/health`); if (response.ok) break; } catch {}
    if (i === 99) throw Error(`Web startup failed: ${webLog}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => {
    let submitted = false;
    const timer = setTimeout(() => { ws.terminate(); reject(Error(`Web journey timeout: ${responseError?.message || webLog}`)); }, 30000);
    ws.on('error', error => { clearTimeout(timer); reject(error); });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', clientId: 'synthetic-user-journey', locale: 'en' })));
    ws.on('message', raw => {
      const event = JSON.parse(raw);
      if (!['snapshot', 'snapshot_delta'].includes(event.type)) return;
      try {
        assert.ok(event.state.tools.includes('bioproblem_create'));
        assert.equal(event.state.planMode, false);
        if (!submitted) {
          submitted = true;
          ws.send(JSON.stringify({ type: 'prompt', text: `Synthetic test input. Resume research problem ${problemId}. Clarify the evidence gap.` }));
        } else if (prepared && !event.state.isStreaming) {
          clearTimeout(timer); ws.close(); resolve();
        }
        if (event.state.errorMessage) throw Error(event.state.errorMessage);
      } catch (error) { clearTimeout(timer); ws.terminate(); reject(error); }
    });
  });
  assert.ifError(responseError);
  const state = JSON.parse(readFileSync(resolve(projectRoot, '.bioproblem/workspaces', problemId, 'problem.json')));
  assert.equal(state.contextVersion, 2);
  assert.equal(state.contextFacts.find(f => f.key === 'species').value, 'mouse');
  assert.ok(state.contextFacts.every(f => f.source === 'synthetic_test' && f.inputOrigin.declaredSyntheticTest));
  assert.equal(calls.filter(n => n === 'bioproblem_create').length, 1);
  assert.equal(calls.filter(n => n === 'bioproblem_prepare_reply').length, 4);
  assert.equal(state.deliveryContracts.length, 4);
  assert.ok(childRequests > 0, 'A real paper-agent child must inherit the configured model');
  assert.ok(observed.length >= 16);
});
