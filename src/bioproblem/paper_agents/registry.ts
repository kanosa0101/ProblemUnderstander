import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePaperAgentManifest, type PaperAgentManifest } from "./manifest.ts";

interface ValidationToolResult {
  toolName: string;
  status: "passed";
  testCaseCount: number;
  comparisonReportPath: string;
  comparisonReportSha256: string;
}

export interface PaperMethodValidationReport {
  schemaVersion: 1;
  paperAgentId: string;
  sourceRepository: string;
  sourceRevision: string;
  dockerImageDigest: string;
  overallStatus: "passed";
  toolResults: ValidationToolResult[];
  independentVerification: {
    status: "passed";
    verificationMode: "source_and_artifact_review";
    reportPath: string;
    reportSha256: string;
  };
}

export interface PaperAgentRegistration {
  manifest: PaperAgentManifest;
  manifestPath: string;
  manifestSha256: string;
  evidenceResourceReady: boolean;
  evidenceResourceAssurance?: "structurally_verified" | "legacy_review_declared";
  evidenceResourceError?: string;
  executableMethodReady: boolean;
  executableMethodError?: string;
  validationReport?: PaperMethodValidationReport;
}

function objectRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function verifiedFile(projectRoot: string, relativePath: string, expectedSha256: string, allowedDirectory: string): string {
  if (
    isAbsolute(relativePath) ||
    relativePath.includes("\\") ||
    relativePath.split("/").some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Paper Agent artifact paths must be project-relative POSIX paths.");
  }
  const root = realpathSync(projectRoot);
  const target = resolve(root, ...relativePath.split("/"));
  if (!within(root, target)) throw new Error("Paper Agent artifact path escapes the project.");
  const realTarget = realpathSync(target);
  const realAllowedDirectory = realpathSync(allowedDirectory);
  if (!within(root, realAllowedDirectory) || !within(realAllowedDirectory, realTarget) || !statSync(realTarget).isFile()) {
    throw new Error("Paper Agent artifact must resolve to a regular file inside its capability directory.");
  }
  const actualSha256 = createHash("sha256").update(readFileSync(realTarget)).digest("hex");
  if (actualSha256 !== expectedSha256) throw new Error("Paper Agent artifact SHA-256 does not match its manifest.");
  return realTarget;
}

function validateSourceRepository(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 2_000 ||
    value !== value.trim() ||
    /[\u0000-\u0020\u007f]/u.test(value)
  ) {
    throw new Error("Validation report sourceRepository is invalid.");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Validation report sourceRepository must be an HTTPS URL.");
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error("Validation report sourceRepository must be a credential-free HTTPS URL without query or fragment.");
  }
  return value;
}

// This verifies byte integrity and resolvable reading locations, never semantic
// correctness, visual inspection, paper identity, or the truth of a Claim.
const verifiedSourceIndexes = new Set<string>();
function verifySourceIndex(indexPath: string, manifest: PaperAgentManifest, projectRoot: string): void {
  const index = objectRecord(JSON.parse(readFileSync(indexPath, "utf8")), "Source index");
  if (index.schemaVersion !== 1 || index.format !== "bioproblem-source-index" || index.paperId !== manifest.paperId ||
    index.status !== "source_indexed" || index.semanticReview !== "not_performed") {
    throw new Error("Source index must identify this paper as source_indexed without a semantic-review attestation.");
  }
  if (!Array.isArray(index.sources) || !index.sources.length || !Array.isArray(index.artifacts) || !index.artifacts.length ||
    !Array.isArray(index.passages) || !index.passages.length) {
    throw new Error("Source index needs original sources, readable artifacts and located passages.");
  }
  const directory = dirname(indexPath);
  const sourceIds = new Set<string>();
  const files = new Map<string, string>();
  const artifactPaths = new Set<string>();
  for (const [kind, entries] of [["source", index.sources], ["artifact", index.artifacts]] as const) {
    for (const entry of entries) {
      const item = objectRecord(entry, `Source index ${kind}`);
      if (typeof item.path !== "string" || typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(item.sha256) || files.has(item.path)) {
        throw new Error("Source index file paths and SHA-256 hashes must be present and unique.");
      }
      files.set(item.path, verifiedFile(projectRoot, item.path, item.sha256, directory));
      if (kind === "source") {
        if (typeof item.sourceId !== "string" || !/^[A-Za-z0-9_-]+$/u.test(item.sourceId) || sourceIds.has(item.sourceId)) {
          throw new Error("Source index source identifiers must be present and unique.");
        }
        sourceIds.add(item.sourceId);
      } else artifactPaths.add(item.path);
    }
  }
  const linesByPath = new Map<string, string[]>();
  for (const entry of index.passages) {
    const passage = objectRecord(entry, "Source index passage");
    const locator = objectRecord(passage.locator, "Source index locator");
    if (typeof passage.sourceId !== "string" || !sourceIds.has(passage.sourceId) ||
      typeof passage.path !== "string" || !artifactPaths.has(passage.path) ||
      !Number.isSafeInteger(passage.startLine) || !Number.isSafeInteger(passage.endLine) ||
      (passage.startLine as number) < 1 || (passage.endLine as number) < (passage.startLine as number) ||
      typeof locator.type !== "string" || !["xml_path", "pdf_page", "text_lines", "table_rows"].includes(locator.type) ||
      typeof locator.value !== "string" || !locator.value.trim() || typeof passage.textSha256 !== "string") {
      throw new Error("Source index passage must bind a source, readable file range and original-source locator.");
    }
    let lines = linesByPath.get(passage.path);
    if (!lines) {
      lines = readFileSync(files.get(passage.path)!, "utf8").split(/\r?\n/u);
      linesByPath.set(passage.path, lines);
    }
    if ((passage.endLine as number) > lines.length ||
      createHash("sha256").update(lines.slice((passage.startLine as number) - 1, passage.endLine as number).join("\n")).digest("hex") !== passage.textSha256) {
      throw new Error("Source index passage range or text SHA-256 does not match its readable artifact.");
    }
  }
  // Reuse the project's parser, never a command or script supplied by a paper.
  // Cached correspondence checks remain valid only for these exact index bytes;
  // every source/artifact hash above is still checked on every registry read.
  const codeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const helper = resolve(codeRoot, "scripts", "prepare_paper_sources.py");
  const key = createHash("sha256").update(projectRoot).update(readFileSync(indexPath)).update(readFileSync(helper)).digest("hex");
  if (!verifiedSourceIndexes.has(key)) {
    const python = resolve(codeRoot, ".bioproblem", "paper-prep-env", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    const result = spawnSync(existsSync(python) ? python : "python", [helper, "verify-index", "--index", indexPath, "--project-root", projectRoot], {
      cwd: codeRoot, encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024, windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    if (result.error || result.status !== 0) {
      throw new Error(`Original-source locator verification failed: ${result.error?.message ?? result.stderr.trim().slice(0, 2000)}`);
    }
    const checked = objectRecord(JSON.parse(result.stdout), "Original-source verification");
    if (checked.status !== "structurally_verified" || checked.semanticReview !== "not_performed") {
      throw new Error("Original-source verification did not pass.");
    }
    if (verifiedSourceIndexes.size >= 64) verifiedSourceIndexes.delete(verifiedSourceIndexes.values().next().value!);
    verifiedSourceIndexes.add(key);
  }
}

function parseValidationReport(
  value: unknown,
  manifest: PaperAgentManifest,
  projectRoot: string,
  agentDirectory: string,
): PaperMethodValidationReport {
  if (!manifest.executableMethod) throw new Error("Paper Agent has no executable method capability.");
  const report = objectRecord(value, "Method validation report");
  const method = manifest.executableMethod;
  if (
    report.schemaVersion !== 1 ||
    report.paperAgentId !== manifest.paperAgentId ||
    report.sourceRevision !== method.sourceRevision ||
    report.dockerImageDigest !== method.dockerImageDigest ||
    report.overallStatus !== "passed"
  ) {
    throw new Error("Method validation report does not match the manifest or has not passed.");
  }

  const sourceRepository = validateSourceRepository(report.sourceRepository);
  const toolResults = report.toolResults;
  if (!Array.isArray(toolResults)) throw new Error("Method validation report must contain toolResults.");
  const parsedToolResults = toolResults.map((item, index) => {
    const tool = objectRecord(item, `toolResults[${index}]`);
    if (
      typeof tool.toolName !== "string" ||
      tool.status !== "passed" ||
      !Number.isSafeInteger(tool.testCaseCount) ||
      (tool.testCaseCount as number) < 1 ||
      typeof tool.comparisonReportPath !== "string" ||
      !tool.comparisonReportPath.startsWith(`.bioproblem/paper-agents/${manifest.paperAgentId}/`) ||
      typeof tool.comparisonReportSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(tool.comparisonReportSha256)
    ) {
      throw new Error(`Method validation report has an invalid result at toolResults[${index}].`);
    }
    return {
      toolName: tool.toolName,
      status: "passed" as const,
      testCaseCount: tool.testCaseCount as number,
      comparisonReportPath: tool.comparisonReportPath,
      comparisonReportSha256: tool.comparisonReportSha256,
    };
  });

  for (const toolName of method.toolNames) {
    const matches = parsedToolResults.filter((tool) => tool.toolName === toolName);
    if (matches.length !== 1) {
      throw new Error(`Method validation report does not verify declared tool ${toolName}.`);
    }
    const comparisonPath = verifiedFile(
      projectRoot,
      matches[0].comparisonReportPath,
      matches[0].comparisonReportSha256,
      agentDirectory,
    );
    const comparison = objectRecord(JSON.parse(readFileSync(comparisonPath, "utf8")) as unknown, `comparison report for ${toolName}`);
    if (
      comparison.schemaVersion !== 1 ||
      comparison.paperAgentId !== manifest.paperAgentId ||
      comparison.toolName !== toolName ||
      comparison.sourceRevision !== method.sourceRevision ||
      comparison.status !== "passed" ||
      !Number.isSafeInteger(comparison.testCaseCount) ||
      (comparison.testCaseCount as number) < 1
    ) {
      throw new Error(`Comparison report for ${toolName} is incomplete or did not pass.`);
    }
  }

  const independentVerification = objectRecord(report.independentVerification, "independentVerification");
  if (
    independentVerification.status !== "passed" ||
    typeof independentVerification.reportPath !== "string" ||
    !independentVerification.reportPath.startsWith(`.bioproblem/paper-agents/${manifest.paperAgentId}/`) ||
    typeof independentVerification.reportSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(independentVerification.reportSha256)
  ) {
    throw new Error("Method validation report lacks a passing independent-verification report.");
  }
  const verificationPath = verifiedFile(
    projectRoot,
    independentVerification.reportPath,
    independentVerification.reportSha256,
    agentDirectory,
  );
  const verification = objectRecord(JSON.parse(readFileSync(verificationPath, "utf8")) as unknown, "independent verification report");
  const verifiedToolNames = verification.verifiedToolNames;
  if (
    verification.schemaVersion !== 1 ||
    verification.paperAgentId !== manifest.paperAgentId ||
    verification.sourceRevision !== method.sourceRevision ||
    verification.status !== "passed" ||
    verification.verificationMode !== "source_and_artifact_review" ||
    !Array.isArray(verifiedToolNames) ||
    verifiedToolNames.some((toolName) => typeof toolName !== "string") ||
    method.toolNames.some((toolName) => !verifiedToolNames.includes(toolName))
  ) {
    throw new Error("Independent verification report is incomplete or did not pass every declared tool.");
  }

  return {
    schemaVersion: 1,
    paperAgentId: manifest.paperAgentId,
    sourceRepository,
    sourceRevision: method.sourceRevision,
    dockerImageDigest: method.dockerImageDigest,
    overallStatus: "passed",
    toolResults: parsedToolResults,
    independentVerification: {
      status: "passed",
      verificationMode: "source_and_artifact_review",
      reportPath: independentVerification.reportPath,
      reportSha256: independentVerification.reportSha256,
    },
  };
}

export function loadPaperAgentRegistration(projectRoot: string, paperAgentId: string): PaperAgentRegistration {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(paperAgentId) || paperAgentId.includes("..")) {
    throw new Error("Invalid Paper Agent ID.");
  }
  const root = realpathSync(projectRoot);
  const bioproblemRoot = realpathSync(resolve(root, ".bioproblem"));
  const registryRoot = realpathSync(resolve(bioproblemRoot, "paper-agents"));
  const agentDirectory = realpathSync(resolve(registryRoot, paperAgentId));
  if (!within(root, bioproblemRoot) || !within(bioproblemRoot, registryRoot) || !within(registryRoot, agentDirectory)) {
    throw new Error("Paper Agent registry directory escapes the project.");
  }
  const manifestPath = resolve(agentDirectory, "manifest.json");
  const manifestRealPath = realpathSync(manifestPath);
  if (!within(agentDirectory, manifestRealPath) || !statSync(manifestRealPath).isFile()) {
    throw new Error("Paper Agent manifest must be a regular file inside the project.");
  }
  const manifestBytes = readFileSync(manifestRealPath);
  const manifestSha256 = createHash("sha256").update(manifestBytes).digest("hex");
  const manifest = parsePaperAgentManifest(JSON.parse(manifestBytes.toString("utf8")) as unknown);
  if (manifest.paperAgentId !== paperAgentId) throw new Error("Paper Agent ID does not match its registry directory.");

  let evidenceResourceReady = false;
  let evidenceResourceAssurance: PaperAgentRegistration["evidenceResourceAssurance"];
  let evidenceResourceError: string | undefined;
  if (manifest.evidenceResource) {
    try {
      const papersRoot = realpathSync(resolve(bioproblemRoot, "papers"));
      if (!within(bioproblemRoot, papersRoot)) throw new Error("Paper resource directory escapes .bioproblem.");
      const resourcePath = verifiedFile(root, manifest.evidenceResource.path, manifest.evidenceResource.sha256, papersRoot);
      if (manifest.evidenceResource.status === "source_indexed") {
        verifySourceIndex(resourcePath, manifest, root);
        evidenceResourceAssurance = "structurally_verified";
      } else {
        // Old declarations remain readable but are not independently certified.
        evidenceResourceAssurance = "legacy_review_declared";
      }
      evidenceResourceReady = true;
    } catch (error) {
      evidenceResourceError = error instanceof Error ? error.message : String(error);
    }
  }

  let executableMethodReady = false;
  let executableMethodError: string | undefined;
  let validationReport: PaperMethodValidationReport | undefined;
  if (manifest.executableMethod) {
    try {
      const reportPath = `.bioproblem/paper-agents/${paperAgentId}/validation-report.json`;
      const verifiedReportPath = verifiedFile(root, reportPath, manifest.executableMethod.validationReportSha256, agentDirectory);
      validationReport = parseValidationReport(
        JSON.parse(readFileSync(verifiedReportPath, "utf8")) as unknown,
        manifest,
        root,
        agentDirectory,
      );
      executableMethodReady = true;
    } catch (error) {
      executableMethodError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    manifest,
    manifestPath: manifestRealPath,
    manifestSha256,
    evidenceResourceReady,
    ...(evidenceResourceAssurance ? { evidenceResourceAssurance } : {}),
    ...(evidenceResourceError ? { evidenceResourceError } : {}),
    executableMethodReady,
    ...(executableMethodError ? { executableMethodError } : {}),
    ...(validationReport ? { validationReport } : {}),
  };
}
