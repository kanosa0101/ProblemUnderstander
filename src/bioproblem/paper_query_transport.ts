import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

type RecordValue = Record<string, any>;
export interface PaperQueryCompletion { runId: string; state: string; output: string; failed: boolean; acceptanceStatus?: string; structuredOutputExpected?: boolean }

// Read only result artifacts identified by the native tool, inside this project's state.
function artifactText(path: unknown, root: string): string {
  if (typeof path !== "string" || !existsSync(path)) return "";
  const delta = relative(realpathSync(resolve(root, ".bioproblem")), realpathSync(path));
  if (!delta || delta === ".." || delta.startsWith(`..${sep}`) || isAbsolute(delta)) return "";
  return readFileSync(path, "utf8");
}

function resultText(item: RecordValue, root: string): string {
  if (item.structuredOutput !== undefined) return JSON.stringify(item.structuredOutput);
  if (item.structuredOutputPath) return artifactText(item.structuredOutputPath, root);
  return typeof item.output === "string" ? item.output : artifactText(item.artifactPaths?.outputPath ?? item.outputPath, root);
}

function acceptanceStatus(item: RecordValue, root: string, runId: string): string | undefined {
  const text = artifactText(item.artifactPaths?.metadataPath, root);
  if (text) {
    try {
      const meta = JSON.parse(text);
      if (meta.runId !== runId) return "invalid_metadata";
      return meta.acceptance?.status;
    } catch { return "invalid_metadata"; }
  }
  return item.acceptance?.status;
}

export function paperQueryCompletions(details: RecordValue, root: string): PaperQueryCompletion[] {
  const status = details.lifecycleStatus;
  const items = Array.isArray(details.completions) ? details.completions
    : status ? status.processTerminal?.state === "observed" && status.steps?.length === 1
      ? [{ ...status, results: [{ ...status.steps[0], artifactPaths: {
        outputPath: resolve(status.artifactsDir, `${status.runId}_paper-agent_output.md`),
        metadataPath: resolve(status.artifactsDir, `${status.runId}_paper-agent_meta.json`),
      } }] }] : [] : [details];
  return items.flatMap((item: RecordValue) => {
    const runId = item.runId ?? item.asyncId ?? item.convId;
    const state = item.state;
    if (typeof runId !== "string" || !["complete", "completed", "done", "failed", "canceled", "cancelled", "error"].includes(state)
      || item.streaming === true) return [];
    const results = Array.isArray(item.results) ? item.results : [];
    const result = results.length === 1 ? results[0] : item;
    const acceptance = acceptanceStatus(result, root, runId) ?? item.acceptance?.status;
    const failed = item.success === false || result.success === false || Boolean(item.error || result.error || item.canceled)
      || Boolean(item.structuredOutputError || result.structuredOutputError)
      || (typeof result.exitCode === "number" && result.exitCode !== 0)
      || ["rejected", "failed", "invalid_metadata", "review-required"].includes(acceptance ?? "")
      || ["failed", "error", "canceled", "cancelled"].includes(state);
    return [{ runId, state, failed, output: resultText(result, root), ...(acceptance ? { acceptanceStatus: acceptance } : {}),
      ...(result.structuredOutputPath ? { structuredOutputExpected: true } : {}) }];
  });
}

export function nativePaperQueryStatus(asyncDir: string, runId: string): RecordValue | undefined {
  const path = resolve(asyncDir, "status.json");
  if (!existsSync(path)) return;
  let status;
  try { status = JSON.parse(readFileSync(path, "utf8")); } catch { return; }
  if (status.runId !== runId || status.processTerminal?.state !== "observed"
    || (status.processTerminal.runId && status.processTerminal.runId !== runId)) return;
  const step = status.steps?.length === 1 ? status.steps[0] : undefined;
  if (!step) return;
  // Native completion notifications may return only a retained path outside the
  // project. Authorize that one artifact through its observed, matching run.
  let captured: RecordValue = {};
  if (step.structuredOutput === undefined && step.structuredOutputPath) {
    try {
      const base = realpathSync(asyncDir), target = realpathSync(step.structuredOutputPath);
      const delta = relative(base, target);
      if (!delta || delta === ".." || delta.startsWith(`..${sep}`) || isAbsolute(delta)) throw new Error("Structured output escaped its native run directory.");
      captured = { structuredOutput: JSON.parse(readFileSync(target, "utf8")) };
    } catch {
      captured = { structuredOutputError: "Native structured output is unavailable, invalid or outside the observed run directory." };
    }
  }
  return { runId, state: status.state, results: [{ ...step, ...captured, artifactPaths: {
    outputPath: resolve(status.artifactsDir, `${runId}_paper-agent_output.md`),
    metadataPath: resolve(status.artifactsDir, `${runId}_paper-agent_meta.json`),
  } }] };
}

/** Discover actual paper children of a native workflow, not task strings in args. */
export function nativeWorkflowPaperQueries(asyncDir: string, runId: string, cwd: string): Array<{ runId: string; asyncDir: string; prompt: string }> {
  try {
    const parent = JSON.parse(readFileSync(resolve(asyncDir, "status.json"), "utf8"));
    if (parent.runId !== runId || parent.mode !== "workflow" || !Array.isArray(parent.steps)
      || realpathSync(parent.cwd) !== realpathSync(cwd)) return [];
    const children = [];
    for (const step of parent.steps) {
      try {
      if (step.agent !== "paper-agent" || step.parentWorkflowRunId !== runId
        || typeof step.runId !== "string" || !/^[a-zA-Z0-9-]+$/.test(step.runId)) continue;
      const childDir = resolve(asyncDir, "..", step.runId);
      const child = JSON.parse(readFileSync(resolve(childDir, "status.json"), "utf8"));
      if (child.runId !== step.runId || child.parentWorkflowRunId !== runId || child.mode !== "single"
        || child.sessionId !== parent.sessionId || child.cwd !== parent.cwd || child.steps?.length !== 1) continue;
      const actual = child.steps[0];
      if (actual.agent !== "paper-agent" || !actual.sessionFile || actual.sessionFile !== step.sessionFile) continue;
      // The child ledger must be inside the launching parent's native session tree.
      const tree = realpathSync(String(parent.sessionId).replace(/\.jsonl$/, ""));
      const path = realpathSync(actual.sessionFile);
      const delta = relative(tree, path);
      if (!delta || delta === ".." || delta.startsWith(`..${sep}`) || isAbsolute(delta)) continue;
      let firstInput;
      for (const line of readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean)) {
        const entry = JSON.parse(line);
        if (entry.type === "message" && entry.message?.role === "user") { firstInput = entry.message.content; break; }
      }
      const prompt = typeof firstInput === "string" ? firstInput
        : Array.isArray(firstInput) ? firstInput.filter(block => block.type === "text").map(block => block.text).join("\n") : "";
      if (!/^(?:Task:\s*)?BIOPROBLEM_INTERNAL_SUBTASK: paper-agent\b/.test(prompt)) continue;
      children.push({ runId: child.runId, asyncDir: childDir, prompt });
      } catch { continue; } // An unavailable sibling must not hide another completed child.
    }
    return children;
  } catch { return []; }
}
