import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResearchScopeGuard } from '../src/bioproblem/research_scope.ts';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'bp-scope-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'.pi'));
  writeFileSync(join(root,'.pi/research-scope.json'),JSON.stringify({version:1,
    deniedRoots:['E:/synthetic/research-workspace/.bioproblem'],
    allowedRoots:['E:/synthetic/research-workspace/.bioproblem/paper-prep-env']}));
  return {root,guard:createResearchScopeGuard(root)};
}
test('blocks out-of-scope scan commands before bash runs',t=>{
  const {guard}=fixture(t);
  for(const command of [
    'ls /e/synthetic/research-workspace/.bioproblem/paper-agents/',
    'cd /e/synthetic/research-workspace/.bioproblem; find . -iname "*scanpy*"',
    'Get-Content E:\\synthetic\\research-workspace\\.bioproblem\\paper-agents\\x\\manifest.json',
    'ls ../.bioproblem/paper-agents/', 'cd ..; ls',
  ]) assert.equal(guard({toolName:'bash',input:{command}})?.block,true,command);
});
test('blocks direct reads and delegated history access',t=>{
  const {guard}=fixture(t);
  for(const toolName of ['read','grep','subagent','eval']) assert.equal(guard({toolName,input:{path:'E:/synthetic/research-workspace/.bioproblem/papers/a'}})?.block,true);
});
test('current input, workflow, Docker and explicit preparation dependency remain usable',t=>{
  const {root,guard}=fixture(t);
  for(const command of [`cat "${root}/inputs/public/data.h5ad"`,
    'node scripts/paper_method_workflow.mjs instructions start',
    `docker run --rm -v "${root}:/project" python:3.11-slim python /project/source.py`,
    '/e/synthetic/research-workspace/.bioproblem/paper-prep-env/Scripts/python.exe scripts/prepare_paper_sources.py'])
    assert.equal(guard({toolName:'bash',input:{command}}),undefined,command);
});
test('allowlisted dependency prefix cannot allow a sibling with matching prefix',t=>{
  const {guard}=fixture(t);
  assert.equal(guard({toolName:'read',input:{path:'E:/synthetic/research-workspace/.bioproblem/paper-prep-env-stolen/answer'}})?.block,true);
});
test('no configuration preserves ordinary workspace behavior',t=>{
  const root=mkdtempSync(join(tmpdir(),'bp-no-scope-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.equal(createResearchScopeGuard(root)({toolName:'bash',input:{command:'ls ../'}}),undefined);
});
