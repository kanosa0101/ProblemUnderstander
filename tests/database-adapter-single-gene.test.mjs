import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("single-gene interaction requests reuse the gene-set adapter and retain the normalized query", () => {
  const code = [
    "import json, runpy",
    "namespace = runpy.run_path(r'scripts/database_adapter.py', run_name='bio_adapter_test')",
    "seen = []",
    "namespace['invoke'].__globals__['get_interactions_for_gene_set'] = lambda genes: seen.append(genes) or {'fixture': True}",
    "one = namespace['invoke']({'operation': 'interactions', 'gene_name': 'TNFAIP3'})",
    "many = namespace['invoke']({'operation': 'interactions', 'gene_name': 'IGNORED', 'gene_set': 'TNFAIP3,TRAF6'})",
    "assert seen == ['TNFAIP3', 'TNFAIP3,TRAF6'], seen",
    "print(json.dumps({'one': one['query']['geneSet'], 'many': many['query']['geneSet']}))",
  ].join("\n");
  const out = spawnSync(process.env.BIOPROBLEM_PYTHON || "python", ["-c", code], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { one: "TNFAIP3", many: "TNFAIP3,TRAF6" });
});
