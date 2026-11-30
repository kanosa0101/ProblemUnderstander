#!/usr/bin/env node
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const piCli = resolve(projectRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
const usage = `Usage: npm run build-paper-agent -- --paper <DOI|PMID|title|query> [options]

Options:
  --problem-id <id>           Optional originating problem; publication is project-level
  --paper-agent-id <id>       Stable Paper Agent ID (default: derived from --paper)
  --claim-id <id>             Relevant Claim ID; may be repeated
  --capability <name>         paper_resources or method_tools; may be repeated
  --repository-url <url>      Paper-associated HTTPS repository
  --source-revision <rev>     Exact commit or tag when known
  --context <text>            Relevant experimental context
  --help                      Show this message

This command starts Pi and hands the request to the single-call paper-agent-builder.
Paper identity, source access, human review, and method validation remain explicit gates.
`;

function parseArgs(args) {
  const options = new Map();
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    if (key === "--help" || key === "-h") return { help: true };
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
    if (key === "--claim-id" || key === "--capability") {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`${key} requires a value.`);
      options.set(key, [...(options.get(key) ?? []), value]);
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`${key} requires a value.`);
    if (options.has(key)) throw new Error(`${key} may only be supplied once.`);
    options.set(key, value);
  }
  return { options };
}

function required(options, key) {
  const value = options.get(key);
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} is required.`);
  return value.trim();
}

function buildRequest(options) {
  const problemId = options.get("--problem-id");
  if (problemId && !/^bp_[a-f0-9]{32}$/u.test(problemId)) throw new Error("--problem-id must be a ProblemUnderstander ID.");
  const paperReference = required(options, "--paper");
  if (paperReference.length > 500) throw new Error("--paper must be at most 500 characters.");
  const paperAgentId = options.get("--paper-agent-id") ?? `paper_${paperReference.toLowerCase().replace(/[^a-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 100)}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(paperAgentId) || paperAgentId.includes("..")) {
    throw new Error("--paper-agent-id contains unsupported characters.");
  }
  const claimIds = options.get("--claim-id") ?? [];
  if (claimIds.length && !problemId) throw new Error("--claim-id requires an originating --problem-id.");
  if (claimIds.length > 100 || claimIds.some((claimId) => !claimId.trim() || claimId.length > 128) || new Set(claimIds).size !== claimIds.length) {
    throw new Error("--claim-id values must be unique non-empty IDs of at most 128 characters; at most 100 are allowed.");
  }
  const capabilities = options.get("--capability") ?? ["paper_resources", "method_tools"];
  if (capabilities.length < 1 || capabilities.length > 2 || capabilities.some((value) => !["paper_resources", "method_tools"].includes(value)) || new Set(capabilities).size !== capabilities.length) {
    throw new Error("--capability must contain one or both unique values: paper_resources, method_tools.");
  }
  const repositoryUrl = options.get("--repository-url");
  if (repositoryUrl) {
    if (repositoryUrl.length > 2_000) throw new Error("--repository-url must be at most 2000 characters.");
    let parsed;
    try { parsed = new URL(repositoryUrl); } catch { throw new Error("--repository-url must be a credential-free HTTPS URL."); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("--repository-url must be a credential-free HTTPS URL.");
    }
  }
  const sourceRevision = options.get("--source-revision");
  if (sourceRevision && sourceRevision.length > 256) throw new Error("--source-revision must be at most 256 characters.");
  const experimentalContext = options.get("--context");
  if (experimentalContext && experimentalContext.length > 4_000) throw new Error("--context must be at most 4000 characters.");
  return {
    problemId,
    paperReference,
    paperAgentId,
    claimIds,
    capabilities,
    repositoryUrl,
    sourceRevision,
    experimentalContext,
  };
}

function makePrompt(request) {
  return [
    "Call the Pi subagent tool exactly once with agent `paper-agent-builder` and `async: false`.",
    "Pass the following build request to its task. The builder should carry out every feasible phase in this run, save/resume the persistent task, and return its JSON result. If the paper identity is ambiguous or source access is blocked, stop at that gate and report the blocker.",
    "Do not perform paper analysis or write scientific Evidence in the parent session.",
    "Discover a suitable published capability first. Build only if missing, then publish it independently of any Problem. If problemId is supplied, bind the verified publication to that Problem; never copy another Problem's research state.",
    "",
    JSON.stringify(request, null, 2),
  ].join("\n");
}

let parsed;
try {
  parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(usage);
    process.exit(0);
  }
  const request = buildRequest(parsed.options);
  const child = spawn(process.execPath, [piCli, "--approve", "--mode", "text", "--print", makePrompt(request)], {
    cwd: projectRoot,
    stdio: "inherit",
    windowsHide: false,
  });
  child.on("error", (error) => {
    process.stderr.write(`Could not start Pi: ${error.message}\n`);
    process.exitCode = 1;
  });
  child.on("close", (code) => {
    process.exitCode = code ?? 1;
  });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${usage}`);
  process.exitCode = 2;
}
