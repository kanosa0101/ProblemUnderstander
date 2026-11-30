import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("database adapter emits valid JSON when stdout starts with a legacy encoding", () => {
  const python = process.env.BIOPROBLEM_PYTHON || "python";
  const code = [
    "import io, runpy, sys",
    "namespace = runpy.run_path(r'scripts/database_adapter.py', run_name='bio_adapter_test')",
    "namespace['main'].__globals__['invoke'] = lambda request: {'status': 'ok', 'data': 'citation:\\u00a0source'}",
    "sys.stdin = io.StringIO('{}')",
    "sys.stdout.reconfigure(encoding='ascii', errors='strict')",
    "assert sys.stdout.encoding.lower().replace('-', '') == 'ascii', sys.stdout.encoding",
    "assert sys.stdout.errors == 'strict', sys.stdout.errors",
    "namespace['main']()",
  ].join("\n");
  const result = spawnSync(python, ["-c", code], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, PYTHONIOENCODING: "gbk" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    status: "ok",
    data: "citation:\u00a0source",
  });
});
