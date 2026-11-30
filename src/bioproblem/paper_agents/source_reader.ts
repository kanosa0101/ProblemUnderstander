import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPaperAgentRegistration } from "./registry.ts";

interface SourceReadParameters {
  sourceId?: string;
  query?: string;
  tablePath?: string;
  where?: Array<{ column: string; equals: string }>;
  columns?: string[];
  countBy?: string;
  limit?: number;
  offset?: number;
  textOffset?: number;
}

function safeText(value: unknown, field: string, maximum: number, empty = false): string {
  if (typeof value !== "string" || (!empty && !value.trim()) || value.length > maximum || value.includes("\0")) {
    throw new Error(`${field} must be ${empty ? "a" : "a nonempty"} string of at most ${maximum} characters without NUL bytes.`);
  }
  return value;
}

/** Read fixed, bounded source data; never persist Evidence, ToolRuns or paper queries. */
export function readPaperSource(projectRoot: string, registered: Record<string, unknown>[], paperAgentId: string,
  params: SourceReadParameters): Record<string, unknown> {
  const saved = registered.find(agent => agent.paperAgentId === paperAgentId);
  if (!saved) throw new Error("The Paper Agent must be registered with this Problem before reading its sources.");
  const registration = loadPaperAgentRegistration(projectRoot, paperAgentId);
  if (saved.manifestSha256 !== registration.manifestSha256) throw new Error("Registered Paper Agent manifest has changed; register the current resource first.");
  const resource = registration.manifest.evidenceResource;
  if (resource?.status !== "source_indexed") throw new Error("Bounded source reading requires a source_indexed resource.");
  if (saved.evidenceResourceStatus !== "ready" || !registration.evidenceResourceReady || registration.evidenceResourceAssurance !== "structurally_verified") {
    throw new Error(`Paper resource is unavailable or failed integrity verification: ${registration.evidenceResourceError ?? "registration is not ready"}`);
  }
  const limit = params.limit ?? 5, offset = params.offset ?? 0;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) throw new Error("Source read limit must be an integer from 1 to 10.");
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Source read offset must be a nonnegative safe integer.");
  if (params.textOffset !== undefined && (!Number.isSafeInteger(params.textOffset) || params.textOffset < 0
    || params.query === undefined || params.tablePath !== undefined)) {
    throw new Error("textOffset must be a nonnegative safe integer and requires a passage query (which may be empty).");
  }
  if (params.tablePath === undefined && (params.where !== undefined || params.columns !== undefined || params.countBy !== undefined)) {
    throw new Error("Table filters, columns and countBy require tablePath.");
  }
  if (params.tablePath !== undefined && params.query !== undefined) throw new Error("Use exact table filters or a passage query, not both.");
  const args = ["inspect", "--index", resolve(projectRoot, resource.path), "--project-root", resolve(projectRoot),
    `--limit=${limit}`, `--offset=${offset}`];
  if (params.textOffset !== undefined) args.push(`--text-offset=${params.textOffset}`);
  for (const [name, value, maximum] of [["source-id", params.sourceId, 128], ["query", params.query, 2000],
    ["table-path", params.tablePath, 1024], ["count-by", params.countBy, 256]] as const) {
    if (value !== undefined) args.push(`--${name}=${safeText(value, name, maximum, name === "query")}`);
  }
  if (params.columns !== undefined) {
    if (!Array.isArray(params.columns) || !params.columns.length || params.columns.length > 50) throw new Error("Select 1 to 50 table columns.");
    const columns = params.columns.map(column => safeText(column, "column", 256));
    if (columns.some(column => column.includes(",")) || new Set(columns).size !== columns.length) {
      throw new Error("Selected columns must be unique and cannot contain commas in this CLI format.");
    }
    args.push(`--columns=${columns.join(",")}`);
  }
  if (params.where !== undefined) {
    if (!Array.isArray(params.where) || !params.where.length || params.where.length > 20) throw new Error("Supply 1 to 20 exact table filters.");
    for (const filter of params.where) {
      const column = safeText(filter.column, "filter column", 256), value = safeText(filter.equals, "filter equals", 2000, true);
      if (column.includes("=")) throw new Error("Filter column names cannot contain equals signs in this CLI format.");
      args.push(`--where=${column}=${value}`);
    }
  }
  const codeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const helper = resolve(codeRoot, "scripts", "prepare_paper_sources.py");
  const python = resolve(codeRoot, ".bioproblem", "paper-prep-env", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const output = spawnSync(existsSync(python) ? python : "python", [helper, ...args], {
    cwd: codeRoot, shell: false, windowsHide: true, encoding: "utf8", timeout: 30_000, maxBuffer: 256 * 1024,
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (output.error || output.status !== 0) throw new Error(`Source read failed: ${output.error?.message ?? output.stderr.trim().slice(0, 2000)}`);
  const data = JSON.parse(output.stdout);
  if (!data || !["inventory", "passages", "table"].includes(data.kind)) throw new Error("Source reader did not return a bounded source result.");
  if (data.indexSha256 !== resource.sha256 || data.indexPath !== resource.path || data.paperId !== registration.manifest.paperId
    || data.resourceStatus !== "source_indexed" || data.semanticReview !== "not_performed") {
    throw new Error("Source reader result does not match the currently registered index.");
  }
  const result = { ...data, paperAgentId, manifestSha256: registration.manifestSha256,
    evidenceResourceAssurance: "structurally_verified", scientificInterpretation: "not_performed" };
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 64 * 1024) throw new Error("Source read output exceeds 65536 UTF-8 bytes; reduce columns or limit.");
  return result;
}
