import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import bioproblemExtension from "../src/bioproblem/extension.ts";
import { recordFixtureReviews } from './helpers/reviewed-reply.mjs';

test('a valid receipt with an added introduction gets a formatting repair, not another paper query', async t => {
  const tools = new Map(), handlers = new Map();
  bioproblemExtension({ registerTool: tool => tools.set(tool.name, tool), on: (name, fn) => handlers.set(name, fn), appendEntry: () => {} });
  const call = async (name, input) => {
    const out = await tools.get(name).execute('format-repair', input);
    await handlers.get('tool_result')({ toolName: name, input, content: out.content, details: out.details, isError: false });
    return JSON.parse(out.content[0].text);
  };
  const { problemId } = await call('bioproblem_create', { question: 'Synthetic format repair' });
  t.after(() => rmSync(resolve(import.meta.dirname, '../.bioproblem/workspaces', problemId), { recursive: true, force: true }));
  const { claimId } = await call('bioproblem_create_claim', { problemId, text: 'Synthetic bounded unknown' });
  const input = { problemId, contextVersion: 1, statements: [{ claimId, text: 'Unknown', use: 'evidence_gap' }] };
  await recordFixtureReviews(call, input);
  const prepared = await call('bioproblem_prepare_reply', input);
  const ctx = { sessionManager: { getSessionFile: () => 'format-repair.jsonl' } };
  const ending = text => ({ outcome: 'completed', context: { contextMessages: [
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] }
  ] } });
  const repair = handlers.get('agent_before_settle')(ending('Introduction\n' + prepared.renderedText), ctx);
  assert.equal(repair.entries[0].details.reason, 'rendered_text_mismatch');
  assert.match(repair.entries[0].content, /无需重新查论文/);
  assert.equal(handlers.get('agent_before_settle')(ending(prepared.renderedText), ctx), undefined);
  await call('bioproblem_update_context', { problemId, facts: [{ key: 'condition', value: 'Changed condition', source: 'file' }] });
  const stale = handlers.get('agent_before_settle')(ending(prepared.renderedText), ctx);
  assert.equal(stale.entries[0].details.reason, 'missing_or_stale_receipt');
});

test('persisted internal paper tasks return scoped JSON without entering the parent reply repair loop', async () => {
  const handlers = new Map();
  bioproblemExtension({ registerTool: () => {}, on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  // A real problem scope is necessary; without it the parent gate already returns early.
  const regularTools = new Map();
  const ordinary = new Map();
  bioproblemExtension({ registerTool: tool => regularTools.set(tool.name, tool), on: (name, handler) => ordinary.set(name, handler), appendEntry: () => {} });
  const created = await regularTools.get('bioproblem_create').execute('fixture', { question: 'Synthetic internal task gate fixture' });
  const { problemId } = JSON.parse(created.content[0].text);
  const scopedEvent = { toolName: 'bioproblem_record_evidence', input: { problemId }, isError: false, content: [] };
  await handlers.get('tool_result')(scopedEvent);
  await ordinary.get('tool_result')(scopedEvent);
  handlers.get('before_agent_start')({ prompt: 'BIOPROBLEM_INTERNAL_SUBTASK: paper-agent\nScoped internal paper task', systemPrompt: 'Pi' });
  const boundary = { outcome: 'completed', context: { contextMessages: [
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '{"claim_id":"cl_1234","status":"candidate"}' }] }
  ] } };
  const ctx = { sessionManager: { getSessionFile: () => 'persisted-child.jsonl' } };
  try {
    assert.notEqual(ordinary.get('agent_before_settle')(boundary, ctx), undefined);
    assert.equal(handlers.get('agent_before_settle')(boundary, ctx), undefined);
    handlers.get('session_start')({}, { sessionManager: { getBranch: () => [{ type: 'custom', customType: 'bioproblem_internal_subtask' }] } });
    await handlers.get('tool_result')(scopedEvent);
    assert.equal(handlers.get('agent_before_settle')(boundary, ctx), undefined);
  } finally { rmSync(resolve(import.meta.dirname, '../.bioproblem/workspaces', problemId), { recursive: true, force: true }); }
});

test('Pi Task prefix keeps paper children out of parent research and reply orchestration', async () => {
  const handlers=new Map();
  bioproblemExtension({registerTool:()=>{},on:(name,handler)=>handlers.set(name,handler),appendEntry:()=>{}});
  const prompt='Task: BIOPROBLEM_INTERNAL_SUBTASK: paper-agent\nMODE: query\nScoped paper task';
  const out=handlers.get('before_agent_start')({prompt,systemPrompt:'Pi'});
  assert.match(out.systemPrompt,/internal paper-scoped subtask/);
  assert.doesNotMatch(out.systemPrompt,/For user-facing biological research work, execute/);
  assert.doesNotMatch(out.systemPrompt,/collect get_result/);
  assert.equal(handlers.get('agent_before_settle')({outcome:'completed',context:{contextMessages:[]}},
    {sessionManager:{getSessionFile:()=> 'synthetic-child.jsonl'}}),undefined);
});

test("Pi requires a prepared receipt, while an evidence-gap reply needs no proof source", async (t) => {
  const handlers = new Map();
  const tools = new Map();
  bioproblemExtension({ registerTool: (tool) => tools.set(tool.name, tool), on: (name, handler) => handlers.set(name, handler), appendEntry: () => {} });
  const call = async (name, input) => {
    if (name === 'bioproblem_prepare_reply') await recordFixtureReviews(call, input);
    const out = await tools.get(name).execute("settle-fixture", input);
    await handlers.get("tool_result")({ toolName: name, input, content: out.content, details: out.details, isError: false });
    return JSON.parse(out.content[0].text);
  };
  const { problemId } = await call("bioproblem_create", { question: "Synthetic settlement fixture" });
  t.after(() => rmSync(resolve(import.meta.dirname, "../.bioproblem/workspaces", problemId), { recursive: true, force: true }));
  const { claimId } = await call("bioproblem_create_claim", { problemId, text: "Synthetic source coverage Claim" });
  const { evidence } = await call("bioproblem_record_evidence", { problemId, claimId,
    claimText: "Synthetic source coverage Claim", evidenceText: "Synthetic located gap", sourceType: "paper",
    sourceId: "package:settle-fixture", locator: "Methods 2", proposedStance: "unclear", paperAgentStatus: "no_direct_evidence" });
  const ctx = { sessionManager: { getSessionFile: () => "synthetic-parent.jsonl" } };
  const boundary = (text) => ({ outcome: "completed", context: { contextMessages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }] } });
  assert.ok(handlers.has("agent_before_settle"));
  const rejected = await handlers.get("agent_before_settle")(boundary(`Claim ${claimId}; Evidence ${evidence.evidenceId}`), ctx);
  assert.equal(rejected.continue, true);
  assert.equal(rejected.entries[0].type, "custom_message");
  assert.equal(rejected.entries[0].customType, "bioproblem_reply_gate");
  assert.match(rejected.entries[0].content, /系统|System/);
  const fileClosing = { outcome: "completed", context: { contextMessages: [
    { role: "user", content: "Synthetic research question" },
    { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: `Scientific body: Claim ${claimId}; Evidence ${evidence.evidenceId}` }] },
    { role: "toolResult", content: [] },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "The files are available above." }] },
  ] } };
  assert.equal((await handlers.get("agent_before_settle")(fileClosing, ctx))?.continue, false,
    "A second invalid reply after the single focused repair must stop the turn.");
  const unrelatedTurn = { outcome: "completed", context: { contextMessages: [
    ...fileClosing.context.contextMessages,
    { role: "user", content: "Synthetic non-research follow-up" },
    { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Acknowledged." }] },
  ] } };
  assert.equal(await handlers.get("agent_before_settle")(unrelatedTurn, ctx), undefined,
    "The gate must not recheck the preceding user's completed turn.");
  assert.equal(await handlers.get("agent_before_settle")(boundary(`Evidence ${evidence.evidenceId}`), { sessionManager: { getSessionFile: () => undefined } }), undefined);
  const prepared = await call("bioproblem_prepare_reply", { problemId, contextVersion: 1, statements: [
    { claimId, text: "Synthetic gap", use: "evidence_gap", evidenceIds: [], toolRunIds: [] },
  ] });
  assert.doesNotMatch(prepared.renderedText, /来源与定位/);
  assert.equal(await handlers.get("agent_before_settle")(boundary(prepared.renderedText), ctx), undefined);
  assert.equal((await handlers.get("agent_before_settle")(boundary(prepared.renderedText.replace("现有材料", "Changed synthetic gap")), ctx))?.continue, false,
    "Changing the prepared gap text must invalidate the receipt and remain bounded.");
  const additional = await call("bioproblem_record_evidence", { problemId, claimId,
    claimText: "Synthetic source coverage Claim", evidenceText: "Synthetic unprepared correction", sourceType: "paper",
    sourceId: "package:settle-fixture", locator: "Methods 3", proposedStance: "unclear", paperAgentStatus: "no_direct_evidence" });
  const blockedReply = await handlers.get("agent_before_settle")(boundary(`${prepared.renderedText}\n更正：新结果 [来源 2]`), ctx);
  assert.equal(blockedReply?.entries[0].display, true, "The final unresolved blocker must be visible without internal IDs.");
  assert.doesNotMatch(blockedReply.entries[0].content, /(?:bp_|cl_|ev_|run_)[a-f0-9]{32}/);
  assert.equal(blockedReply?.continue, false,
    "An invented answer-local source reference must not pass the receipt check.");
  assert.equal((await handlers.get("agent_before_settle")(boundary(`Evidence ${evidence.evidenceId.slice(0, 12)}…`), ctx))?.continue, false,
    "A reply containing only an abbreviated source ID must also be checked.");
  const abbreviated = `${prepared.renderedText}\nMore evidence: ${evidence.evidenceId.slice(0, 12)}…`;
  assert.equal((await handlers.get("agent_before_settle")(boundary(abbreviated), ctx))?.continue, false,
    "Abbreviated citations must not escape the check even beside complete prepared citations.");
  await call("bioproblem_update_context", { problemId, facts: [{ key: "condition", value: "Changed synthetic condition", source: "file" }] });
  assert.equal((await handlers.get("agent_before_settle")(boundary(prepared.renderedText), ctx)).continue, false,
    "Repeated repairs remain bounded and cannot settle a stale receipt as completed.");
});


test("research tool work settles with a prepared source-free evidence-gap receipt", async (t) => {
  const handlers = new Map(), tools = new Map();
  bioproblemExtension({ registerTool: tool => tools.set(tool.name, tool), on: (name, fn) => handlers.set(name, fn), appendEntry: () => {} });
  const call = async (name, input) => {
    if (name === 'bioproblem_prepare_reply') await recordFixtureReviews(call, input);
    const out = await tools.get(name).execute("missing-citation-test", input);
    await handlers.get("tool_result")({ toolName: name, input, content: out.content, details: out.details, isError: false });
    return JSON.parse(out.content[0].text);
  };
  const { problemId } = await call("bioproblem_create", { question: "Synthetic missing citation test" });
  t.after(() => rmSync(resolve(import.meta.dirname, "../.bioproblem/workspaces", problemId), { recursive: true, force: true }));
  const { claimId } = await call("bioproblem_create_claim", { problemId, text: "Synthetic gap" });
  const { evidence } = await call("bioproblem_record_evidence", { problemId, claimId, claimText: "Synthetic gap", evidenceText: "Located gap",
    sourceType: "paper", sourceId: "PMID:12345678", locator: "Methods 2", proposedStance: "unclear", paperAgentStatus: "no_direct_evidence" });
  const ctx = { sessionManager: { getSessionFile: () => "missing-citation-parent.jsonl" } };
  const ending = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Scientific conclusion without any citation." }] };
  const event = { outcome: "completed", context: { contextMessages: [
    { role: "user", content: "Synthetic research question" }, { role: "toolResult", toolName: "bioproblem_record_evidence", content: [] }, ending,
  ] } };
  assert.equal(handlers.get("agent_before_settle")(event, ctx)?.continue, true);
  const prepared = await call("bioproblem_prepare_reply", { problemId, contextVersion: 1,
    statements: [{ claimId, text: "Scoped gap", use: "evidence_gap", evidenceIds: [], toolRunIds: [] }] });
  assert.doesNotMatch(prepared.renderedText, /来源与定位/);
  assert.equal(handlers.get("agent_before_settle")({ outcome: "completed", context: { contextMessages: [ending] } }, ctx)?.continue, false);
  assert.equal(handlers.get("agent_before_settle")({ outcome: "completed", context: { contextMessages: [
    { ...ending, content: [{ type: "text", text: prepared.renderedText }] },
  ] } }, ctx), undefined);
  handlers.get("before_agent_start")({ systemPrompt: "Pi" });
  assert.equal(handlers.get("agent_before_settle")({ outcome: "completed", context: { contextMessages: [
    { role: "user", content: "Thank you" }, { ...ending, content: [{ type: "text", text: "Acknowledged." }] },
  ] } }, ctx), undefined, "A new non-research turn without tool work is unaffected.");
});
