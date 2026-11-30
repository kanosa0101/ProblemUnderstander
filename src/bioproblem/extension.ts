import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { validateExplanationReview, validateOnePassReplyReview, reviewSourceFingerprint, statementFingerprint, statementBindings, statementSourceIds, type ExplanationReviewInput, type OnePassReplyReviewInput, type ReviewedStatement } from "./explanation_review.ts";
import { inspectMaterialCoverage } from "./material_coverage.ts";
import { paperQueryCompletions, nativePaperQueryStatus, nativeWorkflowPaperQueries } from "./paper_query_transport.ts";
import { matchingMethodRun } from "./method_reuse.ts";
import { validateDeliveryCoverage, type DeliveryContract } from "./delivery_contract.ts";
import { methodAssessmentSchema, validateMethodAssessment, methodPreparationStatus, type MethodAssessment } from "./method_assessment.ts";
import { projectLargeToolResults } from "./context_projection.ts";
import { isExplicitContextChange } from "./context_change.ts";
import { paperMethodResultView } from "./paper_agents/result_view.ts";
import { createResearchScopeGuard } from "./research_scope.ts";
import {
  createPaperAgentBuildTask,
  readPaperAgentBuildTask,
  updatePaperAgentBuildStage,
  type PaperAgentBuildStage,
  type PaperAgentBuildStageStatus,
} from "./paper_agents/builder/task.ts";
import { loadPaperAgentRegistration } from "./paper_agents/registry.ts";
import { listPublishedPaperCapabilities, loadPublishedPaperCapability, publishPaperCapability } from "./paper_agents/capabilities.ts";
import { readPaperSource } from "./paper_agents/source_reader.ts";
import { PaperMethodRuntimeUnavailableError, runPaperMethodTool, paperMethodInputContainerPath, type PaperMethodInputMount } from "./paper_agents/runtime.ts";
import { validateDatabaseQueryParams } from "../../scripts/database-query-validation.mjs";

type FactSourceInput = "user" | "file" | "agent_inference";
type FactSource = FactSourceInput | "system_orchestration" | "source_unknown" | "synthetic_test";
type Stance = "supports" | "partly_supports" | "refutes" | "unclear";
const paperAgentStatuses = ["evidence_found", "no_direct_evidence", "package_incomplete"] as const;
type PaperAgentStatus = (typeof paperAgentStatuses)[number];

interface InputOrigin {
  inputEventId: string;
  inputSource: "interactive" | "rpc" | "extension";
  capturedAt: string;
  textSha256: string;
  declaredSyntheticTest?: true;
  syntheticTestRunId?: string;
}

interface ContextFact {
  key: string;
  value: string;
  source: FactSource;
  inputOrigin?: InputOrigin;
  recordedAt: string;
}

interface ClaimRecord {
  claimId: string;
  text: string;
  status: "open";
  createdAt: string;
  contextVersion?: number;
  contextReviews?: Array<{
    contextVersion: number;
    scope: "in_scope" | "out_of_scope" | "uncertain";
    reason: string;
    evidenceAssessments: Array<{ evidenceId: string; applicability: "applicable" | "not_applicable" | "uncertain"; reason: string }>;
    reviewedAt: string;
  }>;
}

interface EvidenceRecord {
  evidenceId: string;
  claimId: string;
  evidenceText: string;
  sourceType: "paper" | "database" | "tool" | "user";
  sourceId: string;
  locator: string;
  locatorType: string;
  locatorStatus: "locator_pending_review" | "candidate_only";
  proposedStance: Stance;
  paperAgentStatus?: PaperAgentStatus;
  experimentContext: string;
  limitations: string[];
  recordedAt: string;
  contextVersion?: number;
  recordStatus?: "active" | "superseded";
  supersededByEvidenceId?: string;
  supersessionReason?: string;
  supersededAt?: string;
}

interface PaperQueryRecord {
  runId: string;
  contextVersion: number;
  claimIds: string[];
  noDirectEvidenceClaimIds?: string[];
  manifestSha256: string;
  promptSha256: string;
  resultSha256: string;
  status: "completed" | "no_result" | "invalid_result" | "failed" | "canceled";
  completedAt: string;
  acceptanceStatus?: string;
  resumedFromRunId?: string;
}

interface ProblemState {
  schemaVersion: 1;
  problemId: string;
  question: string;
  entities: string[];
  contextVersion: number;
  contextHistory: Array<Record<string, unknown>>;
  contextFacts: ContextFact[];
  claims: ClaimRecord[];
  evidence: EvidenceRecord[];
  toolRuns: Record<string, unknown>[];
  paperAgents?: Record<string, unknown>[];
  verificationPolicy?: "explanation_review_v1" | "one_pass_reply_v1";
  methodAssessmentRequired?: boolean;
  methodAssessments?: MethodAssessment[];
  deliveryContracts?: DeliveryContract[];
  explanationReviews?: Array<{ reviewId: string; mode?: "recorded_review" | "one_pass_reply"; sourceFingerprint: string; statementFingerprint: string;
    contextVersion: number; recordedAt: string; review: ExplanationReviewInput | OnePassReplyReviewInput }>;
  createdAt: string;
  updatedAt: string;
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workspaceRoot = resolve(projectRoot, ".bioproblem", "workspaces");
const problemMutationQueues = new Map<string, Promise<void>>();

function problemFile(problemId: string): string {
  if (!/^bp_[a-f0-9]{32}$/.test(problemId)) throw new Error("Invalid ProblemUnderstander ID.");
  return resolve(workspaceRoot, problemId, "problem.json");
}

function readProblem(problemId: string): ProblemState {
  return JSON.parse(readFileSync(problemFile(problemId), "utf8")) as ProblemState;
}

function saveProblem(state: ProblemState): void {
  const path = problemFile(state.problemId);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: "wx" });
  renameSync(temporary, path);
}

async function updateProblem<T>(problemId: string, update: (state: ProblemState) => T | Promise<T>): Promise<T> {
  const previous = problemMutationQueues.get(problemId) ?? Promise.resolve();
  let release = () => {};
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  const queued = previous.then(() => gate);
  problemMutationQueues.set(problemId, queued);
  await previous;
  try {
    const state = readProblem(problemId);
    const value = await update(state);
    state.updatedAt = new Date().toISOString();
    saveProblem(state);
    return value;
  } finally {
    release();
    if (problemMutationQueues.get(problemId) === queued) problemMutationQueues.delete(problemId);
  }
}

function newFact(fact: { key: string; value: string; source: FactSourceInput }, inputOrigin?: InputOrigin): ContextFact {
  let source: FactSource = fact.source;
  if (fact.source === "user") {
    source = inputOrigin?.inputSource === "extension"
      ? "system_orchestration"
      : inputOrigin?.declaredSyntheticTest
        ? "synthetic_test"
      : inputOrigin
        ? "user"
        : "source_unknown";
  }
  return {
    ...fact,
    source,
    ...(fact.source === "user" && inputOrigin ? { inputOrigin: { ...inputOrigin } } : {}),
    recordedAt: new Date().toISOString(),
  };
}

function result(content: unknown, details: Record<string, unknown> = {}) {
  const text = typeof content === "string" ? content : JSON.stringify(content, null, 2);
  return { content: [{ type: "text" as const, text }], details };
}

function validatePaperAgentStatus(value: unknown): PaperAgentStatus | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !paperAgentStatuses.includes(value as PaperAgentStatus)) {
    throw new Error("Unsupported paper-agent status. Preserve one of the declared status values exactly.");
  }
  return value as PaperAgentStatus;
}

export function validatePaperQueryResult(output: string, paperId: string, claimIds: string[]): { claimStatuses: Record<string, PaperAgentStatus> } | undefined {
  const trimmed = output.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu);
  let value: unknown;
  try {
    value = JSON.parse(fenced?.[1] ?? trimmed) as unknown;
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result = value as Record<string, unknown>;
  if (result.paper_id !== paperId || !Array.isArray(result.claim_ids) || !Array.isArray(result.recorded_evidence_ids)) return undefined;
  if (result.evidence_status !== undefined && !paperAgentStatuses.includes(result.evidence_status as PaperAgentStatus)) return undefined;
  const expected = new Set(claimIds);
  if (result.claim_ids.some((id) => typeof id !== "string" || !expected.has(id))
    || result.claim_ids.length !== expected.size || new Set(result.claim_ids).size !== expected.size) return undefined;
  const claimResults = Array.isArray(result.claim_results)
    ? result.claim_results.map((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? entry as Record<string, unknown> : undefined)
    : result.claim_results !== null && typeof result.claim_results === "object" && !Array.isArray(result.claim_results)
      ? Object.entries(result.claim_results as Record<string, unknown>).map(([claimId, entry]) => entry !== null && typeof entry === "object" && !Array.isArray(entry)
        ? { ...(entry as Record<string, unknown>), claim_id: (entry as Record<string, unknown>).claim_id ?? claimId } : undefined)
      : [];
  if (claimResults.length !== expected.size || claimResults.some((entry) => !entry)) return undefined;
  const returnedResults = claimResults.map((entry) => entry?.claim_id);
  if (returnedResults.some((id) => typeof id !== "string" || !expected.has(id)) || new Set(returnedResults).size !== expected.size) return undefined;
  const perClaimStatuses = claimResults.map((entry) => entry?.evidence_status ?? entry?.status);
  if (perClaimStatuses.some((status) => status !== undefined && !paperAgentStatuses.includes(status as PaperAgentStatus))) return undefined;
  if (result.evidence_status === undefined && perClaimStatuses.some((status) => !paperAgentStatuses.includes(status as PaperAgentStatus))) return undefined;
  if (!result.recorded_evidence_ids.every((id) => typeof id === "string")) return undefined;
  const claimStatuses = Object.fromEntries(claimResults.map((entry) => [
    String(entry?.claim_id), (entry?.evidence_status ?? entry?.status ?? result.evidence_status) as PaperAgentStatus,
  ]));
  return { claimStatuses };
}

function claimContextView(state: ProblemState, claim: ClaimRecord) {
  const review = claim.contextReviews?.findLast((item) => item.contextVersion === state.contextVersion);
  const assessedContextVersion = review?.contextVersion ?? claim.contextVersion ?? null;
  const requiresContextReview = assessedContextVersion !== state.contextVersion;
  return {
    claimId: claim.claimId,
    assessedContextVersion,
    requiresContextReview,
    scope: review?.scope ?? (requiresContextReview ? "unassessed" : "in_scope"),
    evidence: state.evidence.filter((item) => item.claimId === claim.claimId && item.recordStatus !== "superseded").map((item) => {
      const assessment = review?.evidenceAssessments.find((entry) => entry.evidenceId === item.evidenceId);
      return {
        evidenceId: item.evidenceId,
        recordedContextVersion: item.contextVersion ?? null,
        applicability: assessment?.applicability ?? (!requiresContextReview && item.contextVersion === state.contextVersion
          ? "current_candidate" : "pending_context_review"),
        reason: assessment?.reason ?? "No explicit applicability review for this context version.",
      };
    }),
  };
}

function problemReadView(state: ProblemState) {
  const claimContext = state.claims.map((claim) => claimContextView(state, claim));
  const active = state.evidence.filter((item) => item.recordStatus !== "superseded");
  return {
    ...state,
    paperAgents: state.paperAgents?.map(agent => ({ ...agent,
      evidenceResourceAssurance: agent.evidenceResourceAssurance
        ?? (agent.evidenceResourceStatus === "ready" ? "legacy_review_declared" : undefined) })),
    summary: {
      contextVersion: state.contextVersion,
      claims: { total: state.claims.length, open: state.claims.filter((claim) => claim.status === "open").length,
        needsContextReview: claimContext.filter((claim) => claim.requiresContextReview).length },
      evidence: { total: state.evidence.length, active: active.length, superseded: state.evidence.length - active.length },
      toolRuns: { total: state.toolRuns.length, statuses: state.toolRuns.reduce<Record<string, number>>((counts, run) => {
        const status = String(run.status ?? "unknown");
        counts[status] = (counts[status] ?? 0) + 1;
        return counts;
      }, {}) },
      paperAgents: (state.paperAgents ?? []).length,
      methodPreparation: methodPreparationStatus(state),
      paperQueries: (state.paperAgents ?? []).reduce((count, agent) => count + ((agent.paperQueries ?? []) as PaperQueryRecord[]).filter((query) => query.status === "completed").length, 0),
      paperQueryAttempts: (state.paperAgents ?? []).reduce((count, agent) => count + ((agent.paperQueries ?? []) as PaperQueryRecord[]).length, 0),
    },
    claimContext,
    contextEligibleEvidenceIds: claimContext.filter((claim) => !claim.requiresContextReview && claim.scope === "in_scope")
      .flatMap((claim) => claim.evidence.filter((item) => ["applicable", "current_candidate"].includes(item.applicability)).map((item) => item.evidenceId)),
  };
}

const inferencePremisesSchema = Type.Optional(Type.Array(Type.Object({
  claimId: Type.String(), text: Type.String({ minLength: 1, maxLength: 2_000 }),
  evidenceIds: Type.Optional(Type.Array(Type.String(), { maxItems: 100 })),
  toolRunIds: Type.Optional(Type.Array(Type.String(), { maxItems: 100 })),
}), { minItems: 1, maxItems: 40, description: "Inference only: one explicit premise per factual subclaim, bound to its existing Claim and sources. This records declared coverage, not semantic validation." }));

function validateStatementOwnership(state: ProblemState, statement: ReviewedStatement): void {
  const databaseOperations = new Set(["gene_summary", "gene_enrichment", "pathway", "complex", "interactions", "disease", "domain", "pubmed_candidates", "europepmc_fulltext_search"]);
  if (statement.use === "method_result" && (!statement.toolRunIds?.length || statement.evidenceIds?.length)) {
    throw new Error("A method_result requires method ToolRun IDs directly, not copied Evidence.");
  }
  for (const binding of statementBindings(statement)) {
    if (!state.claims.some(claim => claim.claimId === binding.claimId)) throw new Error(`Unknown Claim ID: ${binding.claimId}.`);
    for (const id of binding.evidenceIds ?? []) {
      const evidence = state.evidence.find(item => item.evidenceId === id);
      if (!evidence) throw new Error(`Unknown Evidence ID: ${id}.`);
      if (evidence.claimId !== binding.claimId) throw new Error(`Evidence does not belong to this Claim: ${id}.`);
      if (evidence.recordStatus === "superseded") throw new Error(`Evidence is superseded: ${id}.`);
    }
    for (const id of binding.toolRunIds ?? []) {
      const run = state.toolRuns.find(item => item.toolRunId === id);
      if (!run) throw new Error(`Unknown ToolRun ID: ${id}.`);
      if (binding.explicitPremise || run.operation === "paper_method" || databaseOperations.has(String(run.operation))) {
        if (!Array.isArray(run.claimIds) || !run.claimIds.includes(binding.claimId)) {
          throw new Error(`ToolRun is not linked to this Claim; database queries, method runs, and inference premises require a saved Claim link: ${id}.`);
        }
      }
      if (statement.use === "method_result") {
        if (run.operation !== "paper_method" || run.status !== "completed") {
          throw new Error("A method_result requires a completed paper method ToolRun.");
        }
        if (run.contextVersion !== state.contextVersion) throw new Error("A method_result requires the current background version.");
        const inputs = (run.query as { inputFiles?: Array<{ path: string; sizeBytes: number; sha256: string }> } | undefined)?.inputFiles;
        if (!Array.isArray(inputs)) throw new Error("A method_result requires recorded input identities, including an empty list for parameter-only methods.");
        const mounts = resolveProblemInputs(state.problemId, inputs.map(input => input.path));
        for (const [index, mount] of mounts.entries()) {
          const bytes = readFileSync(mount.path);
          if (bytes.length !== inputs[index].sizeBytes || createHash("sha256").update(bytes).digest("hex") !== inputs[index].sha256) {
            throw new Error("Method result input integrity no longer matches the recorded execution.");
          }
        }
        if (!verifiedMethodOutputs(state, run).length) throw new Error("A method_result requires persisted, hash-checked output files.");
      }
      if (run.operation === "external_database_request" && !(binding.evidenceIds ?? []).some((evidenceId) => {
        const evidence = state.evidence.find((item) => item.evidenceId === evidenceId);
        return evidence?.claimId === binding.claimId && evidence.sourceType === "database" && evidence.recordStatus !== "superseded";
      })) {
        throw new Error(`Observed external database request ${id} is query trace only; bind a database Evidence record to ${binding.claimId} before citing it.`);
      }
    }
  }
}

function paperSourceKeys(value: string): string[] {
  const identifiers = value.match(/10\.\d{4,9}\/[^\s;()]+|PMID[: -]*\d+|PMC\d+/gi) ?? [];
  return [value, ...identifiers].map((item) => item.toLowerCase().replace(/^pmid[: -]+/, "pmid:").replace(/[.,]$/, ""));
}

function paperBuildErrors(problemId: string, paperAgentId: string) {
  if (existsSync(resolve(projectRoot, ".bioproblem/paper-agents", paperAgentId, "capability-publication.json"))) {
    try {
      const published = loadPublishedPaperCapability(projectRoot, paperAgentId)!;
      return { hasResourceBuildTask: published.capabilities.paper_resources, hasMethodBuildTask: published.capabilities.method_tools,
        resourceBuildError: published.capabilities.paper_resources ? undefined : "Resource branch has not been published as ready.",
        methodBuildError: published.capabilities.method_tools ? undefined : "Method branch has not been published as ready." };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { hasResourceBuildTask: false, hasMethodBuildTask: false, resourceBuildError: message, methodBuildError: message };
    }
  }
  const taskRoot = resolve(projectRoot, ".bioproblem/paper-agent-builds");
  const builds = (existsSync(taskRoot) ? readdirSync(taskRoot) : []).filter((id) => /^pab_[a-f0-9]{32}$/.test(id))
    .flatMap((id) => {
      try {
        return [readPaperAgentBuildTask(projectRoot, id)];
      } catch (error) {
        if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
        throw error;
      }
    })
    .filter((task) => task.problemId === problemId && task.paperAgentId === paperAgentId);
  const buildError = (capability: "paper_resources" | "method_tools", stages: PaperAgentBuildStage[]) => {
    const task = builds.find((item) => item.capabilities.includes(capability) && stages.some((stage) => item.stages[stage].status !== "passed"));
    return task ? `Paper Agent build ${task.taskId} has stages not passed: ${stages.filter((stage) => task.stages[stage].status !== "passed").join(", ")}. Complete the recorded phases before registering this branch.` : undefined;
  };
  return {
    hasResourceBuildTask: builds.some((task) => task.capabilities.includes("paper_resources")),
    hasMethodBuildTask: builds.some((task) => task.capabilities.includes("method_tools")),
    resourceBuildError: buildError("paper_resources", ["source_discovery", "paper_resource_preparation", "paper_resource_review"]),
    methodBuildError: buildError("method_tools", ["source_discovery", "method_repository_review", "reference_execution", "method_tool_adaptation", "independent_review", "runtime_validation"]),
  };
}

function readyPaperSources(state: ProblemState): Map<string, Record<string, unknown>> {
  const keys = new Map<string, Record<string, unknown>>();
  for (const saved of state.paperAgents ?? []) {
    try {
      const registration = loadPaperAgentRegistration(projectRoot, String(saved.paperAgentId));
      if (!registration.evidenceResourceReady || saved.evidenceResourceStatus !== "ready"
        || paperBuildErrors(state.problemId, String(saved.paperAgentId)).resourceBuildError
        || saved.manifestSha256 !== registration.manifestSha256) continue;
      const raw = JSON.parse(readFileSync(registration.manifestPath, "utf8"));
      const source = { ...saved, evidenceResourceAssurance: registration.evidenceResourceAssurance };
      const identifiers = raw.sourceIdentifiers ?? raw.identifiers ?? {};
      const index = registration.evidenceResourceAssurance === "structurally_verified"
        ? JSON.parse(readFileSync(resolve(projectRoot, registration.manifest.evidenceResource!.path), "utf8")) : undefined;
      const pmid = typeof identifiers.pmid === "string" ? identifiers.pmid.match(/(?:PMID[: -]*)?(\d+)/i)?.[1] : undefined;
      const pmcid = typeof identifiers.pmcid === "string" ? identifiers.pmcid.match(/PMC\d+/i)?.[0] : undefined;
      const aliases = [registration.manifest.paperId, `package:${registration.manifest.paperId}`,
        identifiers.doi, pmid ? `PMID:${pmid}` : undefined, pmcid,
        ...(index?.sources ?? []).filter((item: { kind?: string; sourceId?: string }) => item.kind === "text")
          .flatMap((item: { sourceId?: string; sourceUrl?: string }) => [item.sourceId, item.sourceUrl])];
      for (const alias of aliases) if (typeof alias === "string") for (const key of paperSourceKeys(alias)) keys.set(key, source);
    } catch {
      // Missing or changed registrations cannot satisfy a source-capability requirement.
    }
  }
  return keys;
}

function stateFingerprint(state: ProblemState): string {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

interface MethodOutputArtifact {
  path: string;
  sizeBytes: number;
  sha256: string;
}

function verifiedMethodOutputs(state: ProblemState, run: Record<string, unknown>): MethodOutputArtifact[] {
  const artifacts = run.outputArtifacts ?? [];
  if (!Array.isArray(artifacts)) throw new Error("Method output artifacts must be an array.");
  const directory = resolve(workspaceRoot, state.problemId, "method-runs", String(run.toolRunId));
  return artifacts.map((item) => {
    const artifact = item as MethodOutputArtifact;
    if (!artifact || typeof artifact.path !== "string" || isAbsolute(artifact.path) || artifact.path.includes("\\")
      || artifact.path.split("/").some((part) => !part || part === "." || part === "..")
      || !Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes < 0
      || typeof artifact.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
      throw new Error("Method output artifact metadata is invalid.");
    }
    const target = realpathSync(resolve(projectRoot, artifact.path));
    const path = relative(directory, target);
    if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) || !statSync(target).isFile()) {
      throw new Error("Method output artifact must remain inside its recorded method run directory.");
    }
    if (statSync(target).size !== artifact.sizeBytes
      || createHash("sha256").update(readFileSync(target)).digest("hex") !== artifact.sha256) {
      throw new Error("Method output artifact integrity does not match its saved hash and size.");
    }
    return artifact;
  });
}

function markdownCell(value: unknown): string {
  const text = value === undefined || value === null || value === "" ? "—" : String(value);
  return text.replaceAll("|", "\\|").replace(/\r?\n/g, "<br>");
}

function markdownQuote(value: unknown): string {
  return String(value ?? "—").split(/\r?\n/).map((line) => `> ${line}`).join("\n");
}

function jsonCodeBlock(value: unknown): string {
  const text = JSON.stringify(value ?? null, null, 2);
  const longestTicks = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longestTicks + 1));
  return `${fence}json\n${text}\n${fence}`;
}

function renderReport(state: ProblemState, generatedAt: string): string {
  const lines = [
    "# ProblemUnderstander Research Record",
    "",
    `- Problem ID: ${state.problemId}`,
    `- Generated: ${generatedAt}`,
    `- Context version: ${state.contextVersion}`,
    "",
    "## Research question",
    "",
    markdownQuote(state.question),
    "",
    "## Entities",
    "",
    state.entities.length ? state.entities.map((entity) => `- ${entity}`).join("\n") : "None recorded.",
    "",
    "## Experimental context",
    "",
    "| Field | Value | Source | Pi input event | Recorded at |",
    "| --- | --- | --- | --- | --- |",
    ...(state.contextFacts.length
      ? state.contextFacts.map((fact) => `| ${markdownCell(fact.key)} | ${markdownCell(fact.value)} | ${markdownCell(fact.source)} | ${markdownCell(fact.inputOrigin ? `${fact.inputOrigin.inputSource} (${fact.inputOrigin.inputEventId})` : "—")} | ${markdownCell(fact.recordedAt)} |`)
      : ["| — | No context facts recorded. | — | — | — |"]),
    "",
    "## Claims and evidence",
    "",
  ];

  if (!state.claims.length) lines.push("No Claims recorded.", "");
  for (const claim of state.claims) {
    const context = claimContextView(state, claim);
    lines.push(`### ${claim.claimId}`, "", markdownQuote(claim.text), "", `Claim status: ${claim.status}`,
      `Context review required: ${context.requiresContextReview}; scope: ${context.scope}`, "");
    const evidence = state.evidence.filter((item) => item.claimId === claim.claimId);
    if (!evidence.length) {
      lines.push("No evidence linked.", "");
      continue;
    }
    for (const item of evidence) {
      lines.push(
        `#### Evidence ${item.evidenceId}`,
        "",
        markdownQuote(item.evidenceText),
        "",
        `- Source: ${markdownCell(item.sourceType)} — ${markdownCell(item.sourceId)}`,
        `- Locator: ${markdownCell(item.locator)}`,
        `- Locator type: ${markdownCell(item.locatorType)}`,
        `- Review state: ${markdownCell(item.locatorStatus)}`,
        `- Record state: ${item.recordStatus === "superseded" ? `Superseded by: ${markdownCell(item.supersededByEvidenceId)}` : "active"}`,
        ...(item.recordStatus === "superseded" && item.supersessionReason
          ? [`- Supersession reason: ${markdownCell(item.supersessionReason)}`]
          : []),
        `- Proposed stance: ${markdownCell(item.proposedStance)}`,
        `- Recorded context version: ${item.contextVersion ?? "unknown"}`,
        `- Context applicability: ${context.evidence.find((entry) => entry.evidenceId === item.evidenceId)?.applicability ?? "historical_superseded"}`,
        ...(item.paperAgentStatus ? [`- Reader status: ${markdownCell(item.paperAgentStatus)}`] : []),
        `- Experimental context: ${markdownCell(item.experimentContext)}`,
        ...(item.limitations.length ? ["- Limitations:", ...item.limitations.map((limitation) => `  - ${limitation}`)] : []),
        "",
      );
    }
  }

  const unlinkedEvidence = state.evidence.filter((item) => !state.claims.some((claim) => claim.claimId === item.claimId));
  if (unlinkedEvidence.length) {
    lines.push("### Evidence without a matching Claim", "");
    for (const item of unlinkedEvidence) {
      lines.push(`- ${item.evidenceId}: ${markdownCell(item.sourceId)}; locator=${markdownCell(item.locator)}; state=${markdownCell(item.locatorStatus)}`);
    }
    lines.push("");
  }

  lines.push("## Database and tool runs", "");
  if (!state.toolRuns.length) lines.push("No tool runs recorded.", "");
  for (const run of state.toolRuns) {
    lines.push(
      `### ${markdownCell(run.toolRunId)}`,
      "",
      `- Operation: ${markdownCell(run.operation)}`,
      `- Status: ${markdownCell(run.status)}`,
      `- Source: ${markdownCell(run.source)}`,
      `- Source URL: ${markdownCell(run.sourceUrl)}`,
      ...(Array.isArray(run.claimIds) && run.claimIds.length ? [`- Claims: ${run.claimIds.map(markdownCell).join(", ")}`] : []),
      "",
      "Query:",
      "",
      jsonCodeBlock(run.query),
      "",
      "Result:",
      "",
      jsonCodeBlock(run.data ?? run.result ?? run.error ?? null),
      "",
      ...(run.provenance ? ["Provenance:", "", jsonCodeBlock(run.provenance), ""] : []),
      ...(run.runtime ? ["Runtime:", "", jsonCodeBlock(run.runtime), ""] : []),
      ...(Array.isArray(run.outputArtifacts) && run.outputArtifacts.length
        ? ["Output artifacts:", "", jsonCodeBlock(run.outputArtifacts), ""]
        : []),
    );
  }
  lines.push("## Registered paper capabilities", "");
  const paperAgents = state.paperAgents ?? [];
  if (!paperAgents.length) lines.push("No Paper Agents registered.", "");
  for (const agent of paperAgents) {
    lines.push(
      `### ${markdownCell(agent.paperAgentId)} — ${markdownCell(agent.title)}`,
      "",
      `- Paper: ${markdownCell(agent.paperId)}`,
      `- Version: ${markdownCell(agent.version)}`,
      `- Evidence resource: ${markdownCell(agent.evidenceResourceStatus)}`,
      `- Executable method: ${markdownCell(agent.executableMethodStatus)}`,
      ...(agent.evidenceResourceError ? [`- Evidence resource issue: ${markdownCell(agent.evidenceResourceError)}`] : []),
      ...(agent.executableMethodError ? [`- Method issue: ${markdownCell(agent.executableMethodError)}`] : []),
      "",
    );
  }
  lines.push("---", "", "This report is a snapshot of saved ProblemUnderstander state. Evidence locators marked pending review are not independently verified.", "");
  return lines.join("\n");
}

function runDatabaseAdapter(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const script = resolve(projectRoot, "scripts", "database_adapter.py");
  const executable = process.env.BIOPROBLEM_PYTHON || "python";
  return new Promise((resolveResult, reject) => {
    const child = spawn(executable, [script], {
      cwd: projectRoot,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 1_000_000) child.kill();
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-8_000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Python adapter: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const envelope = JSON.parse(stdout) as Record<string, unknown>;
        if (code !== 0 && envelope.status !== "error") {
          reject(new Error(`Database adapter exited ${code}: ${stderr}`));
          return;
        }
        resolveResult(envelope);
      } catch {
        reject(new Error(`Database adapter returned invalid JSON: ${stderr || stdout.slice(0, 2_000)}`));
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

function observedExternalDatabaseRuns(command: string, output: string, isError: boolean): Array<Record<string, unknown>> {
  if (!/\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|requests?\.(?:get|post)|fetch\s*\()/i.test(command)) return [];
  const allowedHosts = ["ncbi.nlm.nih.gov", "ebi.ac.uk", "uniprot.org", "reactome.org", "gprofiler.com", "gprofiler.eu",
    "string-db.org", "gtexportal.org", "ensembl.org", "humanproteinatlas.org", "clinicaltrials.gov"];
  const urls = [...command.matchAll(/https?:\/\/[^\s"'<>]+/gi)].map((match) => match[0].replace(/[),;]+$/u, ""));
  const uniqueUrls = [...new Set(urls)];
  const statusCode = output.match(/HTTP\/\d(?:\.\d)?\s+(\d{3})/i)?.[1];
  const failed = isError || (statusCode !== undefined && Number(statusCode) >= 400);
  const preview = output.slice(0, 2_000).replace(/((?:api[_-]?key|access[_-]?token|token|password|email)=)[^&\s]+/gi, "$1[redacted]");
  return uniqueUrls.flatMap((rawUrl) => {
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== "https:" || !allowedHosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) return [];
      url.username = "";
      url.password = "";
      for (const key of [...url.searchParams.keys()]) {
        if (/^(?:api[_-]?key|access[_-]?token|token|password|email)$/i.test(key)) url.searchParams.set(key, "[redacted]");
      }
      const source = allowedHosts.find((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))!;
      return [{ toolRunId: `run_${randomUUID().replaceAll("-", "")}`, operation: "external_database_request",
        status: failed ? "error" : statusCode ? "completed" : output ? "response_observed" : "no_response", claimIds: [],
        source, sourceUrl: url.toString(), observedAt: new Date().toISOString(),
        query: { transport: "bash", commandSha256: createHash("sha256").update(command).digest("hex") },
        data: { responseSha256: createHash("sha256").update(output).digest("hex"), responseLength: output.length,
          ...(preview ? { responsePreview: preview } : {}), ...(statusCode ? { httpStatus: Number(statusCode) } : {}) } }];
    } catch {
      return [];
    }
  });
}

function pathIsWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function resolveProblemInputs(problemId: string, inputFiles: string[]): PaperMethodInputMount[] {
  if (inputFiles.length > 20) throw new Error("A method run may mount at most 20 input files.");
  if (!inputFiles.length) return [];
  if (new Set(inputFiles).size !== inputFiles.length) throw new Error("Method input files must be unique.");
  const workspaceRealPath = realpathSync(workspaceRoot);
  const problemDirectory = realpathSync(resolve(workspaceRealPath, problemId));
  if (!pathIsWithin(workspaceRealPath, problemDirectory)) throw new Error("ProblemUnderstander workspace path escapes its store.");
  const inputRoot = realpathSync(resolve(problemDirectory, "inputs"));
  if (!pathIsWithin(problemDirectory, inputRoot)) throw new Error("ProblemUnderstander inputs directory escapes its workspace.");
  return inputFiles.map((logicalName, index) => {
    if (
      !logicalName ||
      logicalName.length > 1_000 ||
      logicalName.includes("\\") ||
      /[\u0000-\u001f\u007f<>:"|?*]/u.test(logicalName) ||
      isAbsolute(logicalName)
    ) {
      throw new Error("Input files must be safe relative paths under the ProblemUnderstander inputs directory.");
    }
    const segments = logicalName.split("/");
    if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
      throw new Error("Input files must be safe relative paths under the ProblemUnderstander inputs directory.");
    }
    const lexicalPath = resolve(inputRoot, ...segments);
    if (!pathIsWithin(inputRoot, lexicalPath)) throw new Error("Input file path escapes the ProblemUnderstander inputs directory.");
    const realPath = realpathSync(lexicalPath);
    if (!pathIsWithin(inputRoot, realPath) || !statSync(realPath).isFile()) {
      throw new Error("Each method input must resolve to a regular file inside the ProblemUnderstander inputs directory.");
    }
    return {
      path: realPath,
      logicalName,
      containerPath: paperMethodInputContainerPath(logicalName, index),
    };
  });
}

function createPaperMethodRunDirectory(problemId: string, toolRunId: string): string {
  const workspaceRealPath = realpathSync(workspaceRoot);
  const problemDirectory = realpathSync(resolve(workspaceRealPath, problemId));
  if (!pathIsWithin(workspaceRealPath, problemDirectory)) throw new Error("ProblemUnderstander workspace path escapes its store.");
  const runsDirectory = resolve(problemDirectory, "method-runs");
  mkdirSync(runsDirectory, { recursive: true });
  const realRunsDirectory = realpathSync(runsDirectory);
  if (!pathIsWithin(problemDirectory, realRunsDirectory)) throw new Error("Method runs directory escapes the ProblemUnderstander workspace.");
  const runDirectory = resolve(realRunsDirectory, toolRunId);
  mkdirSync(runDirectory);
  const realRunDirectory = realpathSync(runDirectory);
  if (!pathIsWithin(problemDirectory, realRunDirectory)) throw new Error("Method run directory escapes the ProblemUnderstander workspace.");
  return realRunDirectory;
}

async function sha256File(path: string): Promise<string> {
  return await new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

async function collectPaperMethodArtifacts(directory: string, prefix = ""): Promise<Array<Record<string, unknown>>> {
  const root = realpathSync(directory);
  const artifacts: Array<Record<string, unknown>> = [];
  const visit = async (current: string, relativeDirectory: string): Promise<void> => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const target = resolve(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Method output contains a symbolic link; refusing to record an unsafe artifact path.");
      const realTarget = realpathSync(target);
      if (!pathIsWithin(root, realTarget)) throw new Error("Method output artifact escapes its run directory.");
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await visit(realTarget, relativePath);
      } else if (entry.isFile()) {
        const metadata = statSync(realTarget);
        artifacts.push({
          path: prefix ? `${prefix}/${relativePath}` : relativePath,
          sizeBytes: metadata.size,
          sha256: await sha256File(realTarget),
        });
      } else {
        throw new Error("Method output contains a non-regular file; refusing to record it as an artifact.");
      }
      if (artifacts.length > 10_000) throw new Error("Method output contains too many files to record.");
    }
  };
  await visit(root, "");
  return artifacts;
}

function isBiologicalResearchInput(text: string): boolean {
  return /\b(?:gene|genome|genomic|variant|transcript|expression|protein|cell|tissue|pathway|disease|organism|dataset|rna|dna|assay|immune|knockdown|stimulat\w*|qpcr|elisa|pbmc|organoid)\b|基因|基因组|变异|转录|表达|蛋白|细胞|组织|通路|疾病|免疫|敲低|刺激|数据集|供者|样本/i.test(text);
}

function retrievalTarget(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const path = url.pathname.replace(/\/+$/, "").toLowerCase();
    return path ? `${host}${path}` : host;
  } catch {
    return undefined;
  }
}

function retrievalTargetsIn(text: string): string[] {
  return [...new Set((text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [])
    .map((url) => url.replace(/[),;\]}]+$/, ""))
    .map(retrievalTarget)
    .filter((target): target is string => Boolean(target)))];
}

function rateLimitedSourceBlock(toolName: string, input: unknown, targets: Set<string>) {
  if (!targets.size) return undefined;
  let serialized = "";
  try { serialized = JSON.stringify(input ?? ""); } catch { serialized = String(input ?? ""); }
  let decoded = serialized.toLowerCase();
  try { decoded = decodeURIComponent(decoded); } catch { /* Keep the raw serialized arguments. */ }
  const proxies = /(?:r\.jina\.ai|webcache\.googleusercontent\.com|archive\.(?:org|is|ph|today)|wayback\.archive-it\.org)/i.test(decoded);
  const repeatedTarget = [...targets].some((target) => decoded.includes(target));
  const networkClientWithoutUrl = toolName === "bash"
    && /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|requests?\.(?:get|post)|fetch\s*\()/i.test(decoded)
    && retrievalTargetsIn(decoded).length === 0;
  if (!proxies && !repeatedTarget && !networkClientWithoutUrl) return undefined;
  return { block: true, reason: "An HTTP 403/429 source was encountered earlier in this research turn. Do not retry it through URL variants, proxies, caches, mirrors, or opaque download scripts; use retrieved evidence, one separately linked official data file if available, or preserve the field as unknown." };
}

export default function bioproblemExtension(pi: ExtensionAPI) {
  const researchScopeGuard = createResearchScopeGuard(projectRoot);
  const syntheticTestRunId = process.env.BIOPROBLEM_SYNTHETIC_TEST_RUN_ID?.trim();
  pi.on("context", (event, ctx) => ({ messages: projectLargeToolResults(event.messages,
    { root: projectRoot, cwd: ctx.cwd, sessionFile: ctx.sessionManager.getSessionFile() }) }));
  let pendingInputOrigin: InputOrigin | undefined;
  let pendingRequestText: string | undefined;
  let activeRequestText: string | undefined;
  let activeInputOrigin: InputOrigin | undefined;
  let replyProblemId: string | undefined;
  let pendingProblemCreation = false;
  let pendingContextChange: { problemId: string; inputEventId: string } | undefined;
  let explicitSeparateProblemRequest = false;
  let replyReceipt: { problemId: string; contextVersion: number; stateSha256: string;
    renderedText: string;
    sourceCapabilities: Array<{ paperAgentId: string; manifestSha256: string }>;
    statements: Array<ReviewedStatement & { renderedText: string }>; references: Array<{ text: string }> } | undefined;
  let replyRepairCount = 0;
  let completedPaperQueryThisTurn = false;
  let internalSubtask = false;
  const rateLimitedRetrievalTargets = new Set<string>();
  const pendingPaperQueries = new Map<string, {
    problemId: string; paperAgentId: string; contextVersion: number; claimIds: string[];
    paperId: string; manifestSha256: string; promptSha256: string; asyncDir?: string; resumedFromRunId?: string;
  }>();
  // Keep completed/invalid scopes too: native resume creates a different run ID.
  const paperQueryScopes = new Map<string, NonNullable<ReturnType<typeof pendingPaperQueries.get>>>();
  const paperQueryWorkflows = new Map<string, string>();
  const registerPaperQuery = (prompt: string, runId: string, asyncDir?: string) => {
    if (paperQueryScopes.has(runId) || !/\bMODE\s*[:=]\s*[`"']?query\b/i.test(prompt)) return;
    const problemIds = [...new Set(prompt.match(/bp_[a-f0-9]{32}/g) ?? [])];
    if (problemIds.length !== 1) return;
    const state = readProblem(problemIds[0]);
    const claimIds = [...new Set(prompt.match(/cl_[a-f0-9]{32}/g) ?? [])].filter(id => state.claims.some(claim => claim.claimId === id));
    if (!claimIds.length) return;
    const normalizedPrompt = prompt.replaceAll("\\", "/").toLowerCase();
    const agents = [...new Set(readyPaperSources(state).values())].filter(saved => {
      const path = loadPaperAgentRegistration(projectRoot, String(saved.paperAgentId)).manifest.evidenceResource?.path;
      return path && normalizedPrompt.includes(dirname(path).replaceAll("\\", "/").toLowerCase());
    });
    if (agents.length !== 1) return;
    const registration = loadPaperAgentRegistration(projectRoot, String(agents[0].paperAgentId));
    const scope = { problemId: state.problemId, paperAgentId: String(agents[0].paperAgentId), contextVersion: state.contextVersion,
      claimIds, paperId: registration.manifest.paperId, manifestSha256: String(agents[0].manifestSha256),
      promptSha256: createHash("sha256").update(prompt).digest("hex"), ...(asyncDir ? { asyncDir } : {}) };
    pendingPaperQueries.set(runId, scope); paperQueryScopes.set(runId, scope);
    pi.appendEntry("bioproblem_paper_query_started", { runId, scope });
  };
  const resumeScope = (id: unknown) => typeof id === "string"
    ? [...paperQueryScopes].filter(([runId]) => runId === id || runId.startsWith(id)) : [];
  const scopeCurrent = (scope: NonNullable<ReturnType<typeof pendingPaperQueries.get>>) => {
    try {
    const state = readProblem(scope.problemId);
    return state.contextVersion === scope.contextVersion && scope.claimIds.every(id => state.claims.some(c => c.claimId === id))
      && state.paperAgents?.some(a => a.paperAgentId === scope.paperAgentId && a.manifestSha256 === scope.manifestSha256)
      && loadPaperAgentRegistration(projectRoot, scope.paperAgentId).manifestSha256 === scope.manifestSha256;
    } catch { return false; }
  };

  const completePaperQueries = async (details: Record<string, unknown>) => {
    for (let completion of paperQueryCompletions(details, projectRoot)) {
      const scope = pendingPaperQueries.get(completion.runId);
      if (!scope) continue;
      if (!completion.failed && !completion.output.trim() && scope.asyncDir) {
        const observed = nativePaperQueryStatus(scope.asyncDir, completion.runId);
        if (!observed && completion.structuredOutputExpected) continue; // Keep pending until native status is terminal.
        const captured = observed && paperQueryCompletions(observed, projectRoot).find(item => item.runId === completion.runId);
        if (captured) completion = captured;
      }
      const validation = !completion.failed && completion.output.trim()
        ? validatePaperQueryResult(completion.output, scope.paperId, scope.claimIds) : undefined;
      const status: PaperQueryRecord["status"] = ["canceled", "cancelled"].includes(completion.state) ? "canceled"
        : completion.failed ? "failed" : !completion.output.trim() ? "no_result" : validation ? "completed" : "invalid_result";
      const query: PaperQueryRecord = { runId: completion.runId, contextVersion: scope.contextVersion, claimIds: scope.claimIds,
        noDirectEvidenceClaimIds: scope.claimIds.filter((id) => validation?.claimStatuses[id] === "no_direct_evidence"),
        manifestSha256: scope.manifestSha256, promptSha256: scope.promptSha256,
        resultSha256: createHash("sha256").update(completion.output).digest("hex"), status, completedAt: new Date().toISOString(),
        ...(scope.resumedFromRunId ? { resumedFromRunId: scope.resumedFromRunId } : {}),
        ...(completion.acceptanceStatus ? { acceptanceStatus: completion.acceptanceStatus } : {}) };
      await updateProblem(scope.problemId, (state) => {
        const saved = state.paperAgents?.find((item) => item.paperAgentId === scope.paperAgentId);
        if (!saved || saved.manifestSha256 !== scope.manifestSha256) return;
        const queries = (saved.paperQueries ??= []) as PaperQueryRecord[];
        if (!queries.some((item) => item.runId === query.runId)) queries.push(query);
      });
      pendingPaperQueries.delete(completion.runId);
      replyProblemId = scope.problemId;
      completedPaperQueryThisTurn ||= status === "completed";
      pi.appendEntry("bioproblem_paper_query", { problemId: scope.problemId, paperAgentId: scope.paperAgentId, ...query });
    }
  };

  const refreshPaperQueries = async () => {
    for (const [runId, asyncDir] of paperQueryWorkflows) {
      for (const child of nativeWorkflowPaperQueries(asyncDir, runId, projectRoot)) {
        registerPaperQuery(child.prompt, child.runId, child.asyncDir);
      }
    }
    for (const [runId, scope] of pendingPaperQueries) {
      if (!scope.asyncDir) continue;
      const observed = nativePaperQueryStatus(scope.asyncDir, runId);
      if (observed) await completePaperQueries(observed);
    }
  };

  const restoreSessionScope = (_event: unknown, ctx: { sessionManager: { getBranch(): Array<{ type: string; customType?: string; data?: unknown }> } }) => {
    pendingPaperQueries.clear();
    paperQueryScopes.clear();
    paperQueryWorkflows.clear();
    replyReceipt = undefined;
    replyProblemId = undefined;
    pendingContextChange = undefined;
    internalSubtask = false;
    activeInputOrigin = undefined;
    activeRequestText = undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom") continue;
      const data = entry.data as Record<string, unknown> | undefined;
      if (entry.customType === "bioproblem_input_origin" && typeof data?.inputEventId === "string" && typeof data.textSha256 === "string") {
        activeInputOrigin = data as unknown as InputOrigin;
      }
      if (entry.customType === "bioproblem_internal_subtask") internalSubtask = true;
      if (entry.customType === "bioproblem_problem_created" && typeof data?.problemId === "string"
        && /^bp_[a-f0-9]{32}$/.test(data.problemId)) replyProblemId = data.problemId;
      if (entry.customType === "bioproblem_context_change_required" && typeof data?.problemId === "string"
        && typeof data.inputEventId === "string") pendingContextChange = { problemId: data.problemId, inputEventId: data.inputEventId };
      if (entry.customType === "bioproblem_context_change_applied" && data?.inputEventId === pendingContextChange?.inputEventId) pendingContextChange = undefined;
      if (!data || typeof data.runId !== "string") continue;
      if (entry.customType === "bioproblem_paper_workflow_started" && typeof data.asyncDir === "string") {
        paperQueryWorkflows.set(data.runId, data.asyncDir);
      }
      if (entry.customType === "bioproblem_paper_query_started") {
        const scope = data.scope as Parameters<typeof pendingPaperQueries.set>[1];
        if (scope && /^bp_[a-f0-9]{32}$/.test(scope.problemId) && Array.isArray(scope.claimIds)) {
          pendingPaperQueries.set(data.runId, scope); paperQueryScopes.set(data.runId, scope);
        }
      } else if (entry.customType === "bioproblem_paper_query") pendingPaperQueries.delete(data.runId);
    }
  };
  pi.on("session_start", restoreSessionScope);
  pi.on("session_tree", restoreSessionScope);

  pi.on("tool_call", (event) => {
    if (pendingContextChange && event.input.problemId === pendingContextChange.problemId
      && ["bioproblem_run_paper_method", "bioproblem_record_evidence", "bioproblem_record_explanation_review", "bioproblem_prepare_reply"].includes(event.toolName)) {
      return { block: true, reason: "The researcher explicitly changed the scientific context. Call bioproblem_update_context with the actual new conditions before evidence, analysis or reply binding; then review affected Claims. Do not turn this reminder into a user fact." };
    }
    if (event.toolName === "subagent" && event.input.action === "resume") {
      const matches = resumeScope(event.input.id);
      if (matches.length > 1) return { block: true, reason: "Ambiguous paper query resume ID; use the complete original run ID." };
      if (matches.length === 1 && !scopeCurrent(matches[0][1])) return { block: true,
        reason: "Paper query scope changed since that run. Start a new scoped query for the current background and capability instead of resuming stale Claims." };
    }
    const rateLimitBlock = rateLimitedSourceBlock(event.toolName, event.input, rateLimitedRetrievalTargets);
    if (rateLimitBlock) return rateLimitBlock;
    const scopeBlock = researchScopeGuard(event);
    if (scopeBlock) return scopeBlock;
    if (event.toolName === "bioproblem_create" && replyProblemId && !explicitSeparateProblemRequest) {
      return { block: true, reason: `This Pi conversation already has active ProblemUnderstander ${replyProblemId}; read and continue the active Problem. Create another only when the researcher explicitly asks for a separate research problem.` };
    }
    if (pendingProblemCreation && !replyProblemId
      && (event.toolName === "bash" || event.toolName === "bio_database_query" || event.toolName === "subagent"
        || event.toolName === "search" || event.toolName === "web_search" || event.toolName === "fetch"
        || (event.toolName.startsWith("bioproblem_") && event.toolName !== "bioproblem_create"))) {
      return { block: true, reason: "For a new biological research question, call bioproblem_create and wait for successful Problem creation before shell, database, paper, resource, or subagent work." };
    }
    if (event.toolName === "plan_update") return { block: true,
      reason: "ProblemUnderstander uses ordinary progress messages and research tools. Do not use the approval plan board or require an implementation click to continue the authorized research workflow." };
  });

  pi.on("tool_result", async (event) => {
    if (event.toolName === "bash") {
      const command = typeof event.input?.command === "string" ? event.input.command : "";
      const output = (event.content ?? []).map((part) => part.type === "text" ? part.text : "").join("\n");
      if (/\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|requests?\.(?:get|post)|fetch\s*\()/i.test(command)
        && /\b(?:403|429)\b/.test(output)) {
        for (const target of retrievalTargetsIn(command)) rateLimitedRetrievalTargets.add(target);
      }
      const databaseRuns = observedExternalDatabaseRuns(command, output, Boolean(event.isError));
      if (replyProblemId && databaseRuns.length) {
        await updateProblem(replyProblemId, (state) => {
          state.toolRuns.push(...databaseRuns.map((run) => ({ ...run, contextVersion: state.contextVersion })));
        });
      }
      return;
    }
    if (event.toolName.startsWith("bioproblem_") || event.toolName === "bio_database_query") {
      if (typeof event.input.problemId === "string" && /^bp_[a-f0-9]{32}$/.test(event.input.problemId)) replyProblemId = event.input.problemId;
      if (event.toolName === "bioproblem_create" && !event.isError) {
        const details = event.details as { problemId?: string } | undefined;
        if (typeof details?.problemId === "string" && /^bp_[a-f0-9]{32}$/.test(details.problemId)) {
          replyProblemId = details.problemId;
          pendingProblemCreation = false;
          explicitSeparateProblemRequest = false;
          pi.appendEntry("bioproblem_problem_created", { problemId: replyProblemId });
        }
      }
      if (event.toolName === "bioproblem_prepare_reply") {
        replyReceipt = undefined;
        if (!event.isError && event.content[0]?.type === "text") {
          const details = event.details as { replyReceipt?: typeof replyReceipt } | undefined;
          const candidate = details?.replyReceipt ?? JSON.parse(event.content[0].text);
          // Compact model-visible output cannot substitute for the full checked receipt.
          if (Array.isArray(candidate?.statements) && Array.isArray(candidate?.references)
            && Array.isArray(candidate?.sourceCapabilities)) replyReceipt = candidate;
        }
      }
      return;
    }
    if (event.toolName !== "subagent" && event.toolName !== "bg_wait") return;
    const details = event.details as Record<string, unknown> | undefined;
    if (!details) return;
    if (event.isError) { await completePaperQueries({ ...details, success: false }); return; }
    const legacy = event.input.action === "spawn" && event.input.type === "paper-agent";
    const native = event.input.agent === "paper-agent";
    const prompt = legacy ? event.input.prompt : native ? event.input.task : undefined;
    const runId = details.convId ?? details.runId ?? details.asyncId ?? event.toolCallId;
    if (event.input.workflow && typeof runId === "string" && typeof details.asyncDir === "string") {
      paperQueryWorkflows.set(runId, details.asyncDir);
      pi.appendEntry("bioproblem_paper_workflow_started", { runId, asyncDir: details.asyncDir });
    }
    await refreshPaperQueries();
    if (event.input.action === "resume" && typeof runId === "string") {
      const matches = resumeScope(event.input.id);
      if (matches.length === 1 && scopeCurrent(matches[0][1])) {
        const [parentRunId, prior] = matches[0];
        const scope = { ...prior, resumedFromRunId: parentRunId,
          promptSha256: createHash("sha256").update(JSON.stringify({ parentPromptSha256: prior.promptSha256, message: event.input.message ?? "" })).digest("hex"),
          asyncDir: typeof details.asyncDir === "string" ? details.asyncDir : undefined };
        pendingPaperQueries.set(runId, scope); paperQueryScopes.set(runId, scope);
        pi.appendEntry("bioproblem_paper_query_started", { runId, scope });
        if (!Array.isArray(details.results) || !details.results.length) return;
        await completePaperQueries({ ...details, runId, state: details.state ?? "complete" });
        return;
      }
    }
    if (typeof prompt === "string" && typeof runId === "string" && /\bMODE\s*[:=]\s*[`"']?query\b/i.test(prompt)) {
      registerPaperQuery(prompt, runId, typeof details.asyncDir === "string" ? details.asyncDir : undefined);
      if (native && event.input.async !== true && Array.isArray(details.results) && details.results.length === 1) {
        await completePaperQueries({ ...details, runId, state: "complete" });
      }
    }
    await completePaperQueries(details);
    const observedIds = [runId, ...paperQueryCompletions(details, projectRoot).map(item => item.runId)];
    const completed = observedIds.flatMap(id => {
      const scope = typeof id === "string" ? paperQueryScopes.get(id) : undefined;
      if (!scope) return [];
      const query = readProblem(scope.problemId).paperAgents?.find(agent => agent.paperAgentId === scope.paperAgentId)
        ?.paperQueries?.find(query => query.runId === id);
      return query?.status === "completed" ? [{ runId: id, paperAgentId: scope.paperAgentId,
        contextVersion: query.contextVersion, claimIds: query.claimIds, status: query.status }] : [];
    });
    if (completed.length) return { content: [...event.content, { type: "text" as const,
      text: JSON.stringify({ bioproblemPaperQueries: completed,
        instruction: "These scoped queries are already recorded as completed. Read their results; do not repeat the same unchanged query merely to register completion. This is not semantic evidence verification." }) }] };
  });

  pi.on("agent_before_settle", (event, ctx) => {
    if (internalSubtask) return; // Paper-scoped JSON tasks are reviewed by the parent, not user replies.
    if (event.outcome !== "completed" || !ctx.sessionManager.getSessionFile() || !replyProblemId) return;
    if (pendingContextChange?.problemId === replyProblemId) {
      const blocked = replyRepairCount >= 1;
      replyRepairCount += 1;
      return { continue: !blocked, entries: [{ type: "custom_message" as const, customType: "bioproblem_context_gate", display: blocked,
        content: blocked ? "本轮明确提出的科研背景变化尚未写入持久状态，不能宣称已完成背景更新。"
          : "Persist the actual researcher-supplied context change with bioproblem_update_context, then review affected Claims before answering. This reminder is system orchestration, not a new user fact." }] };
    }
    const messages = event.context.contextMessages;
    const closing = messages.findLast((item) => item.role === "assistant");
    if (!closing || closing.role !== "assistant" || closing.stopReason !== "stop") return;
    const currentTurn = messages.slice(messages.findLastIndex((item) => item.role === "user") + 1);
    const citationPattern = /\[来源 \d+\]|(?:ev_|cl_|run_)[a-f0-9]{4,32}/;
    const researchTools = new Set(["bio_database_query", "bioproblem_record_evidence", "bioproblem_run_paper_method",
      "bioproblem_check_material_coverage", "bioproblem_read_paper_source", "bioproblem_record_explanation_review",
      "bioproblem_review_claim_context", "bioproblem_supersede_evidence", "bioproblem_prepare_reply"]);
    const researchWork = currentTurn.some((item) => item.role === "toolResult" && researchTools.has(item.toolName))
      || (completedPaperQueryThisTurn && currentTurn.some((item) => item.role === "toolResult" && item.toolName === "subagent"));
    const priorScientificBody = currentTurn.findLast((item) => item.role === "assistant"
      && item.content.some((part) => part.type === "text" && citationPattern.test(part.text)))
      ;
    const message = priorScientificBody || researchWork || replyReceipt ? closing : undefined;
    if (!message || message.role !== "assistant") return;
    const text = message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
    const state = readProblem(replyProblemId);
    const evidenceIds = replyReceipt?.statements.flatMap((item) => statementSourceIds(item).evidenceIds) ?? [];
    const toolRunIds = replyReceipt?.statements.flatMap((item) => statementSourceIds(item).toolRunIds) ?? [];
    const referenceNumbers = [...text.matchAll(/\[来源 (\d+)\]/g)].map((match) => Number(match[1]));
    // Display references are answer-local. Persisted identifiers remain in the receipt only.
    const visibleText = text.replace(/\]\([^\n]*?\)/g, "]");
    const readySources = replyReceipt?.sourceCapabilities?.length ? [...new Set(readyPaperSources(state).values())] : [];
    const sourcesCurrent = replyReceipt?.sourceCapabilities?.every((source) => readySources.some((saved) =>
      saved.paperAgentId === source.paperAgentId && saved.manifestSha256 === source.manifestSha256));
    let outputsCurrent = true;
    try {
      for (const statement of replyReceipt?.statements ?? []) validateStatementOwnership(state, statement);
      for (const id of toolRunIds) {
        const run = state.toolRuns.find((item) => item.toolRunId === id);
        if (run?.operation === "paper_method") verifiedMethodOutputs(state, run);
      }
    } catch {
      outputsCurrent = false;
    }
    const valid = !/(?:ev_|cl_|run_)[a-f0-9]{4,32}/.test(visibleText)
      && text.trim() === replyReceipt?.renderedText.trim()
      && replyReceipt?.problemId === state.problemId && replyReceipt.contextVersion === state.contextVersion
      && replyReceipt.stateSha256 === stateFingerprint(state) && sourcesCurrent && outputsCurrent
      && (replyReceipt.references.length
        ? referenceNumbers.length > 0 && referenceNumbers.every((number) => number >= 1 && number <= replyReceipt!.references.length)
        : referenceNumbers.length === 0 && replyReceipt.statements.every((item) => item.use === "evidence_gap"
          && !statementSourceIds(item).evidenceIds.length && !statementSourceIds(item).toolRunIds.length))
      && replyReceipt.statements.every((item) => text.includes(item.renderedText))
      && replyReceipt.references.every((item) => text.includes(item.text))
      && evidenceIds.every((id) => state.evidence.some((item) => item.evidenceId === id && item.recordStatus !== "superseded"))
      && toolRunIds.every((id) => state.toolRuns.some((item) => item.toolRunId === id));
    if (valid) return;
    const renderedTextOnly = replyReceipt?.problemId === state.problemId
      && replyReceipt.contextVersion === state.contextVersion && replyReceipt.stateSha256 === stateFingerprint(state)
      && sourcesCurrent && outputsCurrent && text.trim() !== replyReceipt.renderedText.trim();
    const blocked = replyRepairCount >= 1;
    replyRepairCount += 1;
    return { continue: !blocked, entries: [{ type: "custom_message" as const, customType: "bioproblem_reply_gate", display: blocked,
      details: { problemId: state.problemId, contextVersion: state.contextVersion, status: blocked ? "blocked" : "repairing",
        reason: renderedTextOnly ? "rendered_text_mismatch" : "missing_or_stale_receipt" },
      content: blocked
        ? "【系统来源核对】本轮答复仍未通过绑定检查，不能作为完成的科研答复。请保留未完成状态与实际阻塞，禁止宣称已验证或已完成。"
        : renderedTextOnly
          ? "【答复格式核对】当前来源、背景和方法产物凭据仍有效；问题是最终文本与刚才 bioproblem_prepare_reply 的 renderedText 不完全一致。请直接逐字输出该 renderedText，不加介绍、内部编号、结语或其他文字。无需重新查论文、收集子任务或登记审阅；不要修改研究状态。"
          : `【系统来源核对】上一版答复尚未通过本轮来源绑定，系统只修正当前失败项，暂不作为最终科研答复。\nSystem repair for ${state.problemId}, contextVersion ${state.contextVersion}: read the current summary and the actual prepare_reply error. Reuse completed scoped queries and results. Correct only the failed source, context or coverage item, then call bioproblem_prepare_reply once more with the current state. Output its renderedText exactly. Do not repeat completed queries or record new researcher facts: this is system orchestration, not researcher input.` }] };
  });

  pi.on("input", (event) => {
    pendingRequestText = event.streamingBehavior ? undefined : event.text;
    rateLimitedRetrievalTargets.clear();
    if (event.source !== "extension") replyRepairCount = 0;
    const suppliedProblemId = event.source !== "extension" ? event.text.match(/\bbp_[a-f0-9]{32}\b/i)?.[0] : undefined;
    if (suppliedProblemId) replyProblemId = existsSync(problemFile(suppliedProblemId)) ? suppliedProblemId : undefined;
    explicitSeparateProblemRequest = event.source !== "extension" && /\b(?:start|create|open|begin)\s+(?:a\s+)?(?:new|separate|independent)\s+(?:biological\s+)?(?:ProblemUnderstander|research\s+problem|problem\s+agent)\b|(?:新建|创建|另建|另开|开始)\s*(?:一个|一项)?\s*(?:新的?|独立(?:的)?|另一个|另起)?\s*(?:ProblemUnderstander|研究问题|科研问题|问题 Agent|研究 Agent)/i.test(event.text);
    pendingProblemCreation = event.source !== "extension" && !event.streamingBehavior
      && !replyProblemId && isBiologicalResearchInput(event.text);
    const inputOrigin: InputOrigin = {
      inputEventId: `inp_${randomUUID().replaceAll("-", "")}`,
      inputSource: event.source,
      capturedAt: new Date().toISOString(),
      textSha256: createHash("sha256").update(event.text, "utf8").digest("hex"),
      ...(syntheticTestRunId || /(?:合成(?:(?:交互|闭环|科研协作|科研工作流|软件|流程|集成|端到端){0,2}测试|自测)|synthetic test(?: sample| input)?)/i.test(event.text)
        ? { declaredSyntheticTest: true as const }
        : {}),
      ...(syntheticTestRunId ? { syntheticTestRunId } : {}),
    };
    if (event.source !== "extension" && !event.streamingBehavior && replyProblemId && !explicitSeparateProblemRequest
      && isExplicitContextChange(event.text)) {
      pendingContextChange = { problemId: replyProblemId, inputEventId: inputOrigin.inputEventId };
      pi.appendEntry("bioproblem_context_change_required", pendingContextChange);
    }
    if (event.streamingBehavior) {
      pendingInputOrigin = undefined;
      activeInputOrigin = undefined;
    } else {
      pendingInputOrigin = inputOrigin;
    }
    pi.appendEntry("bioproblem_input_origin", inputOrigin);
  });
  pi.on("before_agent_start", (event) => {
    replyReceipt = undefined;
    completedPaperQueryThisTurn = false;
    activeInputOrigin = pendingInputOrigin;
    activeRequestText = pendingRequestText;
    pendingRequestText = undefined;
    pendingInputOrigin = undefined;
    if (/^(?:Task:\s*)?BIOPROBLEM_INTERNAL_SUBTASK: (paper-agent|paper-agent-builder|paper-method-verifier)\b/.test(event.prompt ?? "")
      || /^---\r?\nname: (paper-agent|paper-agent-builder|paper-method-verifier)\r?\n/.test(event.prompt ?? "")) {
      if (!internalSubtask) pi.appendEntry("bioproblem_internal_subtask", { classification: "prompt_scoped_internal_task" });
      internalSubtask = true;
      pendingProblemCreation = false;
    }
    const marker = "## Research problem execution contract (system-owned)";
    if (typeof event.systemPrompt !== "string") return;
    const activeProblemContext = replyProblemId
      ? `Active research problem ID: ${replyProblemId}. Reuse it for follow-up turns in this Pi conversation; read its current summary before acting. Create another only when the researcher explicitly asks for a separate problem.`
      : "Active research problem: none. Create one for a new biological research question, then reuse it for follow-up turns in this Pi conversation.";
    const contextChangeNotice = pendingContextChange?.problemId === replyProblemId
      ? "This turn explicitly changes the scientific context. Persist the actual new conditions with bioproblem_update_context before analysis, Evidence or final reply; review affected Claims under the new version."
      : "";
    const markerIndex = event.systemPrompt.indexOf(marker);
    const promptBase = markerIndex >= 0 ? event.systemPrompt.slice(0, markerIndex).trimEnd() : event.systemPrompt.trimEnd();
    if (internalSubtask) return { systemPrompt: `${promptBase}\n\n${marker}\nThis is an internal paper-scoped subtask, not a new researcher question. Follow the supplied role and narrow task. Do not create another Problem or prepare a user-facing reply; the parent owns background, result collection and final source-bound delivery. Return the role's structured JSON only. Record candidates against the supplied Problem/Claims where authorized; preserve source limitations. This is prompt-level task classification, not identity authentication or filesystem isolation.` };
    if (event.systemPrompt.includes(marker) && event.systemPrompt.includes(activeProblemContext)
      && (!contextChangeNotice || event.systemPrompt.includes(contextChangeNotice))) return;
    return { systemPrompt: `${promptBase}\n\n${marker}
${activeProblemContext}
${contextChangeNotice}
For biological research, use .pi/skills/problem-understander-workflow/SKILL.md. The researcher supplies the question and background; answer that request directly.
- First identify whether the current request asks for an explanation, a status update, source investigation, data analysis, or a next-step plan. Do only the work needed for that request; do not launch a literature review or build a method just because the topic is biological.
- For a new biological question without a current Problem ID, call bioproblem_create and wait for success before shell, database, paper, resource, or subagent tools.
- In one-pass source checks, Evidence IDs and ToolRun IDs (evidenceIds/toolRunIds) must belong to the exact Claim in that statement or to its explicitly bound premise. sourceChecks.sourceRecordId must list every bound source exactly once. Briefly state the observed result, why it addresses the requested point, and whether it supports or limits the answer.
- Lead with the answer to the user's actual request. Keep routine replies to one to three connected paragraphs. Use bullets or headings only for a list, comparison or multi-part deliverable. Do not narrate internal review steps or force each Claim into its own section.
- Combine related Claims into a small number of coherent answer passages. Use explicit premises for a synthesis across Claims; do not turn internal Claim records into a visible checklist.
- Follow the request's order and cover every requested part. State a blocking unknown briefly; otherwise proceed and mark it unknown. Ask only when missing information would materially change the scientific interpretation or action.
- Omit executableMethod when no validated method branch exists; never write null.
- After any HTTP 403/429, stop that source for this turn: no retries with changed headers or URL variants, proxy/cache/archive/mirror routes, or opaque download scripts. Continue with retrieved evidence and completed database results; at most one direct official data-file URL already returned in this turn may be fetched, otherwise preserve the field as unknown.
- Before declaring the Problem Agent prepared, bind selected published capabilities and read back their methods. For analysis follow-ups inspect bound/shared capabilities before SDK installs or credential searches; do not scan old development runs.
- Prepare the final response in one bioproblem_prepare_reply call. Include exact quoted deliverables from the current input, map each to an answer excerpt or concrete blocker, and include concise source checks with each coherent answer passage. Group related Claims through explicit inference premises instead of making each Claim a separate visible section. This records one-pass agent reasoning, not independent scientific review. Repeat preparation only after an actual source, context or coverage failure, or when new evidence changes the answer.
- Use method_result for this computation's outputs with successful current-context method ToolRun IDs directly. The system checks input/output hashes and generates actual file links. Do not copy results into ordinary Evidence. A pure output readout needs no fresh paper query; paper findings or biological causal interpretations retain their own source requirements.
- Internal paper tasks must start their child prompt with BIOPROBLEM_INTERNAL_SUBTASK: followed by paper-agent, paper-agent-builder or paper-method-verifier and the loaded role instructions. Use the current CLI agent/task/async schema with persisted artifacts and native completion/bg_wait/status; use Web UI spawn/persist/get_result only when that interface exposes it. Keep the canonical child result and transcript. This is prompt-level task classification, not identity authentication or OS isolation.
- Work in the current workspace and use its registered capabilities or explicitly supplied source/data paths. Do not inspect parent-project problem states, development test outputs, evaluator files or reference answers to solve the research task. Development status documents are not research inputs; retrieve actual scientific sources. Shared dependency/source directories do not authorize copying another problem's conclusions.
- When source investigation is needed for the current request, prepare/build and query a useful newly selected paper if no matching resource exists. Do not ask permission for ordinary local resource construction and do not stop at candidate lists. Preserve actual source blockers.
- Pass the relevant existing Claim IDs to every bio_database_query. An evidence_gap may state that the current gathered material does not establish a Claim; it does not need a source proving absence. Keep the Claim open and do not imply that no evidence exists anywhere. Cite a search ToolRun only when describing that search as a process trace, and do not treat the trace as proof of absence.
- Select papers against the supplied biological context, not gene-name co-occurrence alone: verify the relevant organism, sample/tissue or dataset, cell populations and requested readout before building. A plaque-only study is not a PBMC cell-type comparison. A source-only package may still be useful, but do not claim or build a paper method unless a paper-linked implementation, inputs and executable contract are actually available.
- For every selected paper, assess author-linked repositories, reusable operations, likely relevance to this research direction, and execution feasibility even without a current calculation request. Save a method-opportunity artifact with build_now/defer/unavailable/reuse decisions and reasons. Build useful feasible methods proactively through existing verification; defer expensive/irrelevant candidates with triggers for later construction. Building a method on public examples is distinct from applying it to user data.
- Before final reply preparation, follow paper-method-preparation's Assess before deciding checklist: inspect Methods, code/data availability, relevant supplements and author-linked implementations; call bioproblem_record_method_assessment with checkedSources and per-operation decisions. Read summary.methodPreparation and clear missing assessments/planned unregistered tools before final delivery; no fixed tool count. Partial/defer and scoped unavailable decisions are visible gaps. Missing study data or exploratory results do not establish algorithm unreusability. Never scan old problems or hand-edit state JSON.
- Paper-query tasks must carry the exact registered paperAgentId (not a package directory slug). Use the role's domain-JSON acceptance policy; do not add a conflicting generic attestation requirement. Method construction and verifier gates remain separate. Native rejected acceptance cannot authorize a completed query. Current CLI uses the role outputSchema and structured_output tool; do not hand-escape JSON. Resume by the full original run ID; unchanged problem/Claim/background scope is inherited, while stale resumes are blocked.
- Before construction, call bioproblem_list_paper_agents and bind a suitable published version using bioproblem_register_paper_agent. A new problem does not require rebuilding shared resources or methods. If missing, create a project-level build with bioproblem_create_paper_agent_build_task (problemId/claimIds are optional origin metadata), record real completed source/resource and separate method stages, then publish with bioproblem_publish_paper_agent. Bind the publication to the current problem; never copy another problem's Claims, Evidence, query history or method outputs as current results. Reassess source applicability and execute methods on current inputs.
- Record all required build phases with real artifacts before registering a new branch. Resource and method branches remain independent; a resource-ready manifest does not complete a pending build task or make blocked methods executable.
- A complete open-access JATS XML source can support an indexed text resource when publisher PDF retrieval fails: follow paper-resource-preparation and reuse scripts/render_jats_pdf.py. Preserve the original and hashes, cite section/paragraph/figure identities rather than generated PDF pages, and keep missing figures explicit. Do not stop at a PDF blocker when this indexed text path is available.
- New or changed automatic paper resources must use source_indexed: retain original and derived files, hashes, source-linked locator ranges and explicit missing coverage. Structural verification is not whole-paper semantic review. Never bulk-set reviewed flags or reuse review notes from another paper. Inspect the actual passages/figures needed for each Claim, query the registered Paper Agent at the current context, and include the relevant source check in reply preparation; keep locator_pending_review and scientific uncertainty explicit. Unchanged legacy resources may remain available as legacy_review_declared, never as newly verified science.
- Use bioproblem_read_paper_source for bounded passages and exact table filters/counts from registered indexed resources. Read the returned original locations and raw values; matching-row counts are not independent experiments or scientific support. This read does not replace the current Claim-scoped Paper Agent query, Evidence recording or the final source check.
- On a changed background, update all affected current fact keys together, read the state and review old Claims/Evidence at the exact current version. Historical material is not direct current support. Check already authorized raw materials for the new condition before declaring data missing; expand the reviewed resource if those files are available. Source unavailable, not yet included in resource, and method not ready require different next actions.
- Before the final scientific reply, group related facts into concise answer passages and call bioproblem_prepare_reply once at the current context version. Bind each passage to its existing Claim; use explicit premises when it synthesizes across Claims. Use its rendered text and source list unchanged: answer-local [来源 N] references identify paper titles and figure/table/section locators, database entries, or method output files. Claim/Evidence/ToolRun identifiers are internal tool arguments, never user-facing citations. Do not append unbound scientific assertions; a bare PMID is not a persisted binding. Use source_boundary for mismatching or historical results, not to relabel matching affirmative support. All paper citations require a completed scoped query regardless of use. evidence_gap renders only a concise knowledge-state sentence for the Claim; no source is required to prove the gap. If a locator is pending review, state that status; do not present it as fully checked.
- Prepare the final reply after the last state-changing research tool. Any later state revision or changed source capability invalidates the receipt; prepare again using current records. Method output citations require the saved files and their hashes to match. Do not rerun an unchanged method just to repeat this local integrity check.
- Current paper support requires a registered resource-ready Paper Agent whose hashes still match and a completed query result whose JSON matches the registered paper ID and covers every delegated Claim. Empty, failed, or free-text repair results are recorded as attempts but do not satisfy this gate. After registration, delegate paper-agent through the active transport (CLI agent/task/async) with MODE: query, one Problem ID, one package path and relevant Claim IDs; collect native completion/bg_wait/status and original result artifacts; Web UI wait_all/get_result applies only in that interface.
- After collecting the supported completion result, verify the child's returned recorded_evidence_ids with bioproblem_read. If the child saved Evidence but its final JSON is missing or malformed, reuse the existing active Claim/source candidates; do not record a second candidate merely to complete the parent response. Only add genuinely new evidence, and preserve distinct locators when they support different source observations.
- Copy section labels from inspected source headings, and never guess printed pages. Check the actual comparison/readout/compartment before stating significance or induction. Correct wrong saved interpretations through new Evidence plus supersession.
- An unavailable figure cannot establish absence of a blot, control, validation or significance test from a non-exhaustive caption. Say the available text does not establish it and visual verification is unavailable. If knockdown and knockout terminology is inconsistent, preserve both source statements and unknown model provenance; do not decide that every deficient panel must be the described knockdown. On source re-review correct saved overstatements, including limitations, through supersession before citing them again.
- Save unresolved source conflicts in the affected Evidence limitations with both exact source locators and qualify the final statement itself. Do not recast inconsistent labels as two established populations. Source references retain the recorded limitations; this is not automatic semantic conflict detection.
- Before choosing an executable method, inspect the local published capability manifest and its public usage/input contract for a capability matching the requested input, statistic and output. Use caller-supplied input configurations or the method's input-only example to prepare arguments. Acceptance outputs, native references, grader files and other Problems' outputs are evaluator material, not calling examples or current results; do not search or read them. Register a suitable existing capability with this Problem and query its paper at the current context version; otherwise build a suitable new paper capability. A gene-list annotation cannot substitute for requested expression-matrix TF scoring, and an ad hoc panel average is not a published TF activity method. Do not claim a different method completed the requested analysis.
- Treat a data-analysis request as requiring a suitable paper method: inspect available capabilities and build the missing method before analysis. Delegate the bounded build to paper-agent-builder with its role instructions, input type, requested output and known source; follow paper-method-preparation for original source, container execution, native comparison and registration. Do not replace this path with an unregistered ad hoc host analysis script, manual clustering or invented marker scoring. Read-only file inspection is allowed; scientific analysis runs through bioproblem_run_paper_method after validation, with real input files in the problem inputs directory. If construction is blocked, report the blocker and preserve the unfinished analysis instead of presenting a substitute as completion. Do not install analysis dependencies into the global host Python.
- Missing stimulation-group information does not establish an unstimulated sample. Preserve unknown conditions until an inspected data source or researcher input establishes them. Use ordinary progress messages; do not call plan_update or request an implementation-board approval for this workflow.
- Paper subagents return their scoped internal JSON instead of a user-facing reply; bound their review to relevant methods/results/figures and finish when the requested experiment is absent. Never inject workflow steps or corrections as researcher/user turns.
- A single downstream marker such as NQO1 is compatible with pathway engagement, but does not establish NFE2L2-specific activation or causal dependence. If controls or perturbation efficiency are unknown, describe the pathway-engagement inference as provisional; do not state “NRF2 is activated” as an established result. No change in IL-6 means no drug-associated effect was observed at that readout and condition, not that the drug had no effect overall or that NRF2 is irrelevant. An unvalidated knockdown cannot establish either dependence or independence: a persistent phenotype may reflect inadequate target reduction, while a disappearing phenotype may reflect off-target or toxicity effects. Present proposed validation designs as conditional inferences, not settled decision rules. Use prepared [来源 N] citations and readable locators in tables; full internal IDs belong only in tool arguments. Paper-backed inferences also require a prepared resource and an actual scoped query. A discovery snippet is only a retrieval lead, never paper Evidence or a source-backed design rule before preparation and a Claim/context-scoped Paper Agent query.
These are system workflow instructions, not researcher facts or proof of scientific correctness.` };
  });

  pi.registerTool({
    name: "bioproblem_create",
    label: "Create ProblemUnderstander",
    description: "Create a persistent research problem with its question, entities, and source-tagged scientific conditions. Keep turn-specific work instructions, preparation-only restrictions and requested output formats out of contextFacts; they are not durable scientific facts.",
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 4_000 }),
      entities: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100 })),
      contextFacts: Type.Optional(Type.Array(Type.Object({
        key: Type.String({ minLength: 1, maxLength: 120 }),
        value: Type.String({ minLength: 1, maxLength: 2_000 }),
        source: Type.Union([Type.Literal("user"), Type.Literal("file"), Type.Literal("agent_inference")]),
      }), { maxItems: 100 })),
    }),
    async execute(_toolCallId, params) {
      const now = new Date().toISOString();
      const problemId = `bp_${randomUUID().replaceAll("-", "")}`;
      const contextFacts = (params.contextFacts ?? []).map((fact) => newFact(fact, activeInputOrigin));
      const state: ProblemState = {
        schemaVersion: 1,
        problemId,
        question: params.question,
        entities: params.entities ?? [],
        contextVersion: 1,
        contextHistory: [{ version: 1, recordedAt: now, reason: "created", facts: contextFacts }],
        contextFacts,
        claims: [],
        evidence: [],
        toolRuns: [],
        paperAgents: [],
        verificationPolicy: "one_pass_reply_v1",
        methodAssessmentRequired: true,
        methodAssessments: [],
        explanationReviews: [],
        createdAt: now,
        updatedAt: now,
      };
      saveProblem(state);
      return result({ ...state, workspacePath: dirname(problemFile(problemId)),
        inputsDirectory: resolve(dirname(problemFile(problemId)), "inputs") }, { problemId });
    },
  });

  pi.registerTool({
    name: "bioproblem_record_method_assessment",
    label: "Record Paper Method Assessment",
    description: "Record the sources actually inspected and per-operation build/reuse/defer/unavailable decisions for a currently bound paper. Partial discovery must defer explicitly. No fixed method count; a complete wet-lab-only assessment may have no operations with a scoped summary. This records Agent reasoning, not proof of source interpretation or method validation. Read summary.methodPreparation before final reply; no hand-written assessment JSON is required.",
    parameters: Type.Object({ problemId: Type.String(), paperAgentId: Type.String(), contextVersion: Type.Integer({ minimum: 1 }), assessment: methodAssessmentSchema }),
    async execute(_toolCallId, params) {
      validateMethodAssessment(params.assessment);
      const saved = await updateProblem(params.problemId, state => {
        if (params.contextVersion !== state.contextVersion) throw new Error("Method assessment must use the current context version.");
        const agent = state.paperAgents?.find(a => a.paperAgentId === params.paperAgentId);
        if (!agent) throw new Error("Bind the selected paper before recording its method assessment.");
        const registration = loadPaperAgentRegistration(projectRoot, params.paperAgentId);
        if (registration.manifestSha256 !== agent.manifestSha256) throw new Error("Paper capability changed; register the current version before assessing methods.");
        const record: MethodAssessment = { ...params.assessment, paperAgentId: params.paperAgentId,
          paperId: registration.manifest.paperId, manifestSha256: registration.manifestSha256,
          contextVersion: state.contextVersion, recordedAt: new Date().toISOString() };
        (state.methodAssessments ??= []).push(record);
        return record;
      });
      return result({ assessment: saved, methodPreparation: methodPreparationStatus(readProblem(params.problemId)), semanticValidation: false });
    },
  });

  pi.registerTool({
    name: "bioproblem_read",
    label: "Read ProblemUnderstander",
    description: "Read persistent research state with exact counts and Claim/evidence applicability. Use view=summary for bounded evidence previews and compact ToolRuns; evidenceIds returns only selected full Evidence and its Claim context; view=full retains all original details. Context eligibility does not approve scientific conclusions.",
    parameters: Type.Object({ problemId: Type.String(), view: Type.Optional(Type.Union([Type.Literal("full"), Type.Literal("summary")])),
      evidenceIds: Type.Optional(Type.Array(Type.String(), { minItems: 1, maxItems: 100 })) }),
    async execute(_toolCallId, params) {
      await refreshPaperQueries();
      const state = problemReadView(readProblem(params.problemId));
      if (params.evidenceIds) {
        const evidence = [...new Set(params.evidenceIds)].map(id => {
          const item = state.evidence.find(entry => entry.evidenceId === id);
          if (!item) throw new Error(`Unknown Evidence ID: ${id}.`);
          return item;
        });
        const claimIds = new Set(evidence.map(item => item.claimId));
        return result({ problemId: state.problemId, contextVersion: state.contextVersion, evidence,
          claims: state.claims.filter(item => claimIds.has(item.claimId)),
          claimContext: state.claimContext.filter(item => claimIds.has(item.claimId)).map(item => ({ ...item,
            evidence: item.evidence.filter(entry => params.evidenceIds!.includes(entry.evidenceId)) })) });
      }
      if (params.view !== "summary") return result(state);
      return result({ ...state, contextHistory: undefined, explanationReviews: undefined, detailsOmitted: true,
        methodAssessments: state.methodAssessments?.map(a => ({ paperAgentId: a.paperAgentId, paperId: a.paperId,
          contextVersion: a.contextVersion, manifestSha256: a.manifestSha256, assessmentStatus: a.assessmentStatus,
          summary: a.summary, operations: a.operations.map(({ name, decision, toolName }) => ({ name, decision, toolName })) })),
        fullStatePath: problemFile(state.problemId),
        inputsDirectory: resolve(dirname(problemFile(state.problemId)), "inputs"),
        evidence: state.evidence.map(item => ({ evidenceId: item.evidenceId, claimId: item.claimId,
          preview: item.evidenceText.slice(0, 240), textLength: item.evidenceText.length,
          sourceType: item.sourceType, sourceId: item.sourceId, locator: item.locator, locatorType: item.locatorType,
          locatorStatus: item.locatorStatus, proposedStance: item.proposedStance, paperAgentStatus: item.paperAgentStatus,
          contextVersion: item.contextVersion, recordStatus: item.recordStatus ?? "active", supersededByEvidenceId: item.supersededByEvidenceId })),
        claims: state.claims.map(({ contextReviews, ...claim }) => claim),
        toolRuns: state.toolRuns.map((run) => {
          const query = (run.query ?? {}) as Record<string, unknown>;
          const argumentsJson = JSON.stringify(query.arguments ?? {});
          return { toolRunId: run.toolRunId, operation: run.operation, contextVersion: run.contextVersion,
            status: run.status, source: run.source, sourceUrl: run.sourceUrl, observedAt: run.observedAt,
            claimIds: run.claimIds, outputArtifacts: run.outputArtifacts, rawResultArtifact: run.rawResultArtifact,
            method: run.operation === "paper_method" ? { paperAgentId: query.paperAgentId, toolName: query.toolName,
              arguments: argumentsJson.length <= 4_000 ? query.arguments : undefined,
              argumentsSha256: createHash("sha256").update(argumentsJson).digest("hex"), inputFiles: query.inputFiles } : undefined };
        }),
      });
    },
  });

  pi.registerTool({
    name: "bioproblem_read_paper_source",
    label: "Read Indexed Paper Source",
    description: "Read a bounded source/CSV inventory, original-source passages or exact CSV rows from a currently registered source_indexed Paper Agent. Omit query/tablePath to discover source IDs and table paths; use query for passages, tablePath with where/columns/countBy for tables. Passage query is a case-sensitive literal substring over indexed passage text; use a short term or exact phrase, not separate keywords. The default excerpt includes the first match; use textOffset to continue a long passage and check textTruncated/hasMoreText. Returns hashes, original locations, raw string values and exact row counts. It performs no scientific interpretation and creates no Evidence, ToolRun or completed Paper Agent query. limit is at most 10; countBy covers all matching rows (up to 50 distinct groups).",
    parameters: Type.Object({ problemId: Type.String(), paperAgentId: Type.String({ minLength: 1, maxLength: 128 }),
      sourceId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
      query: Type.Optional(Type.String({ maxLength: 2000 })),
      tablePath: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
      where: Type.Optional(Type.Array(Type.Object({ column: Type.String({ minLength: 1, maxLength: 256 }),
        equals: Type.String({ maxLength: 2000 }) }), { minItems: 1, maxItems: 20 })),
      columns: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { minItems: 1, maxItems: 50 })),
      countBy: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
      offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
      textOffset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
        description: "Zero-based Unicode character offset within each matched passage, distinct from passage offset. Requires query (empty is allowed). Use returned textEndChar to continue; full-passage and excerpt hashes are separate." })),
    }),
    async execute(_toolCallId, params) {
      const state = readProblem(params.problemId);
      const error = paperBuildErrors(params.problemId, params.paperAgentId).resourceBuildError;
      if (error) throw new Error(error);
      return result(JSON.stringify(readPaperSource(projectRoot, state.paperAgents ?? [], params.paperAgentId, params)),
        { problemId: params.problemId, paperAgentId: params.paperAgentId });
    },
  });

  pi.registerTool({
    name: "bioproblem_check_material_coverage",
    label: "Check Paper Material Coverage",
    description: "Compare explicitly supplied raw-material files with one registered paper resource. Distinguish source missing, resource missing/stale and available; save hashes and next actions. Directory authorization follows researcher-supplied paths, not an OS sandbox. Does not approve content review or execute analysis.",
    parameters: Type.Object({ problemId: Type.String(), paperAgentId: Type.String(),
      sourceDirectory: Type.String(), files: Type.Array(Type.String(), { minItems: 1, maxItems: 30 }) }),
    async execute(_toolCallId, params) {
      const state = readProblem(params.problemId);
      if (!state.paperAgents?.some((agent) => agent.paperAgentId === params.paperAgentId)) throw new Error("Register the source paper with this problem first.");
      const registration = loadPaperAgentRegistration(projectRoot, params.paperAgentId);
      if (!registration.evidenceResourceReady || !registration.manifest.evidenceResource) throw new Error("Paper resource is unavailable.");
      const resourceDirectory = dirname(resolve(projectRoot, registration.manifest.evidenceResource.path));
      const data = inspectMaterialCoverage(params.sourceDirectory, resourceDirectory, params.files);
      const run = { toolRunId: `run_${randomUUID().replaceAll("-", "")}`, operation: "material_coverage", status: "ok",
        observedAt: new Date().toISOString(), source: "authorized-material inventory", contextVersion: state.contextVersion,
        query: { ...params, resourceDirectory }, data };
      await updateProblem(state.problemId, (latest) => { latest.toolRuns.push(run); });
      return result({ toolRunId: run.toolRunId, data, contentReviewed: false });
    },
  });

  pi.registerTool({
    name: "bioproblem_record_explanation_review",
    label: "Record Detailed Source Review",
    description: "Optionally save a retrospective, multi-step source interpretation review when the researcher asks for one. Ordinary replies use bioproblem_prepare_reply to check coverage and sources together in one pass; this tool is not a routine prerequisite and does not provide independent scientific validation.",
    parameters: Type.Object({ problemId: Type.String(), contextVersion: Type.Integer({ minimum: 1 }),
      reviews: Type.Array(Type.Object({
        statement: Type.Object({ claimId: Type.String(), text: Type.String({ minLength: 1, maxLength: 4000 }),
          use: Type.Union([Type.Literal("current_support"), Type.Literal("method_result"), Type.Literal("source_boundary"), Type.Literal("evidence_gap"), Type.Literal("inference")]),
          evidenceIds: Type.Optional(Type.Array(Type.String())), toolRunIds: Type.Optional(Type.Array(Type.String())), premises: inferencePremisesSchema }),
        initialText: Type.String({ minLength: 1, maxLength: 4000 }),
        sourceChecks: Type.Array(Type.Object({ sourceRecordId: Type.String(), observation: Type.String({ minLength: 1, maxLength: 2000 }),
          comparator: Type.String({ minLength: 1, maxLength: 1000 }), readout: Type.String({ minLength: 1, maxLength: 1000 }),
          statisticalMeaning: Type.String({ minLength: 1, maxLength: 1000 }), scope: Type.String({ minLength: 1, maxLength: 1000 }),
          verdict: Type.Union([Type.Literal("supports"), Type.Literal("boundary"), Type.Literal("gap"), Type.Literal("contradicts")]),
          reason: Type.String({ minLength: 1, maxLength: 1000 }) }), { maxItems: 100 }),
        revisionReason: Type.String({ minLength: 1, maxLength: 2000 }), recheckedText: Type.String({ minLength: 1, maxLength: 4000 }),
        recheckReason: Type.String({ minLength: 1, maxLength: 2000 }), limitations: Type.Array(Type.String(), { maxItems: 20 })
      }), { minItems: 1, maxItems: 40 }) }),
    async execute(_toolCallId, params) {
      const saved = await updateProblem(params.problemId, (state) => {
        if (params.contextVersion !== state.contextVersion) throw new Error("Explanation review must use current context.");
        const fingerprint = reviewSourceFingerprint(state as unknown as Record<string, unknown>);
        const records = params.reviews.map((review) => {
          validateExplanationReview(review);
          validateStatementOwnership(state, review.statement);
          return { reviewId: `review_${randomUUID().replaceAll("-", "")}`, sourceFingerprint: fingerprint,
            statementFingerprint: statementFingerprint(review.statement), contextVersion: state.contextVersion, recordedAt: new Date().toISOString(), review };
        });
        (state.explanationReviews ??= []).push(...records);
        state.verificationPolicy = "explanation_review_v1";
        return records.map(({ reviewId, statementFingerprint }) => ({ reviewId, statementFingerprint }));
      });
      return result({ reviews: saved, semanticValidation: false, status: "agent_review_recorded" });
    },
  });

  pi.registerTool({
    name: "bioproblem_set_delivery_contract",
    label: "Declare Requested Deliverables",
    description: "Optional explicit record of requested deliverables. Ordinary replies declare the request quotes and answer coverage inside bioproblem_prepare_reply, so a separate declaration is not required. Coverage checks do not judge scientific meaning.",
    parameters: Type.Object({ problemId: Type.String(), items: Type.Array(Type.Object({
      id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,40}$" }), requestQuote: Type.String({ minLength: 1, maxLength: 500 }),
    }), { minItems: 1, maxItems: 30 }) }),
    async execute(_toolCallId, params) {
      if (internalSubtask || !activeInputOrigin) throw new Error("Delivery declarations require the current observed parent input.");
      const current = readProblem(params.problemId);
      const existing = current.deliveryContracts?.find(item => item.inputEventId === activeInputOrigin!.inputEventId
        && item.contextVersion === current.contextVersion);
      if (existing) {
        if (JSON.stringify(existing.items) !== JSON.stringify(params.items)) throw new Error("The current input's delivery contract is already frozen.");
        return result({ contract: existing, semanticValidation: false });
      }
      if (!activeRequestText) throw new Error("A new delivery declaration needs the current observed input text.");
      if (new Set(params.items.map(item => item.id)).size !== params.items.length
        || params.items.some(item => !item.requestQuote.trim() || !activeRequestText!.includes(item.requestQuote))) {
        throw new Error("Every atomic item must have a unique ID and an exact quote from the current input.");
      }
      let contract: DeliveryContract | undefined;
      await updateProblem(params.problemId, state => {
        const contracts = state.deliveryContracts ??= [];
        contract = contracts.find(item => item.inputEventId === activeInputOrigin!.inputEventId && item.contextVersion === state.contextVersion);
        if (contract) {
          if (JSON.stringify(contract.items) !== JSON.stringify(params.items)) throw new Error("The current input's delivery contract is already frozen.");
          return;
        }
        contract = { contractId: `delivery_${randomUUID().replaceAll("-", "")}`, contextVersion: state.contextVersion,
          inputEventId: activeInputOrigin!.inputEventId, inputSha256: activeInputOrigin!.textSha256, items: params.items };
        contracts.push(contract);
      });
      return result({ contract, semanticValidation: false });
    },
  });

  pi.registerTool({
    name: "bioproblem_prepare_reply",
    label: "Prepare Source-bound Reply",
    description: "Prepare a concise answer in one pass. Declare exact quoted deliverables from the current request, map each to an answer excerpt or blocker, and attach one compact source check to each statement. This combines coverage and source mapping; it is an agent self-check, not independent scientific validation. Bind each statement to its existing Claim and render its sources. Use method_result for this computation's outputs with completed current-context method ToolRun IDs directly; input/output hashes are checked and real output links are generated. Use current_support for affirmative Evidence, evidence_gap for current knowledge limits, source_boundary for mismatched sources, and inference for deductions. Reuse an unchanged current source check; research again only when a check fails or evidence changes.",
    parameters: Type.Object({
      problemId: Type.String(), contextVersion: Type.Integer({ minimum: 1 }),
      detail: Type.Optional(Type.Union([Type.Literal("compact"), Type.Literal("full")])),
      deliverables: Type.Optional(Type.Array(Type.Object({
        id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,40}$" }),
        requestQuote: Type.String({ minLength: 1, maxLength: 500 }),
      }), { minItems: 1, maxItems: 30 })),
      deliveryReview: Type.Optional(Type.Array(Type.Object({
        deliverableId: Type.Optional(Type.String()),
        responseExcerpt: Type.Optional(Type.String({ minLength: 1, maxLength: 1_000 })),
        request: Type.String({ minLength: 1, maxLength: 500 }),
        status: Type.Union([Type.Literal("answered"), Type.Literal("blocked")]),
        statementIndexes: Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 40 }),
        reason: Type.String({ minLength: 1, maxLength: 500 }),
      }), { minItems: 1, maxItems: 20, description: "For a multi-part task, map each requested deliverable to zero-based final statement indexes, using actual results or an explicit blocker. This checks coverage links, not scientific correctness." })),
      statements: Type.Array(Type.Object({
        claimId: Type.String(), text: Type.String({ minLength: 1, maxLength: 4_000 }),
        use: Type.Union([Type.Literal("current_support"), Type.Literal("method_result"), Type.Literal("source_boundary"), Type.Literal("evidence_gap"), Type.Literal("inference")]),
        evidenceIds: Type.Optional(Type.Array(Type.String(), { maxItems: 100 })),
        toolRunIds: Type.Optional(Type.Array(Type.String(), { maxItems: 100 })),
        premises: inferencePremisesSchema,
        review: Type.Optional(Type.Object({
          rationale: Type.String({ minLength: 1, maxLength: 1_000 }),
          sourceChecks: Type.Array(Type.Object({
            sourceRecordId: Type.String(), observation: Type.String({ minLength: 1, maxLength: 2_000 }),
            relevance: Type.String({ minLength: 1, maxLength: 1_000 }),
            verdict: Type.Union([Type.Literal("supports"), Type.Literal("boundary"), Type.Literal("gap"), Type.Literal("contradicts")]),
          }), { maxItems: 100 }),
        })),
      }), { minItems: 1, maxItems: 40 }),
    }),
    async execute(_toolCallId, params) {
      if (pendingContextChange?.problemId === params.problemId) {
        throw new Error("Persist the researcher's explicit background change with bioproblem_update_context before preparing a reply.");
      }
      await refreshPaperQueries();
      const persistedState = readProblem(params.problemId);
      const state = problemReadView(persistedState);
      for (const item of params.deliveryReview ?? []) {
        if (!item.statementIndexes.length || item.statementIndexes.some(index => !Number.isInteger(index) || index < 0 || index >= params.statements.length)) {
          throw new Error("Every deliveryReview item must point to existing final statement indexes.");
        }
      }
      const existingDeliveryContract = persistedState.deliveryContracts?.find(item => item.contextVersion === state.contextVersion
        && item.inputEventId === activeInputOrigin?.inputEventId);
      let deliveryContract = existingDeliveryContract;
      let persistDeliveryContract = false;
      if (activeInputOrigin && !internalSubtask && !existingDeliveryContract) {
        if (!activeRequestText || !params.deliverables?.length) {
          throw new Error("Include the current request's exact quoted deliverables in this reply preparation.");
        }
        if (new Set(params.deliverables.map(item => item.id)).size !== params.deliverables.length
          || params.deliverables.some(item => !item.requestQuote.trim() || !activeRequestText!.includes(item.requestQuote))) {
          throw new Error("Each requested item must have a unique ID and quote the current input exactly.");
        }
        deliveryContract = { contractId: `delivery_${randomUUID().replaceAll("-", "")}`, contextVersion: state.contextVersion,
          inputEventId: activeInputOrigin.inputEventId, inputSha256: activeInputOrigin.textSha256, items: params.deliverables };
        persistDeliveryContract = true;
      } else if (existingDeliveryContract && params.deliverables
        && JSON.stringify(existingDeliveryContract.items) !== JSON.stringify(params.deliverables)) {
        throw new Error("The current input's delivery contract is already frozen.");
      }
      if (params.contextVersion !== state.contextVersion) throw new Error("Reply must use the current context version.");
      const preparedSources = readyPaperSources(state);
      const methodAgents = (state.paperAgents ?? []).map(agent => {
        if (!state.methodAssessments?.some(a => a.paperAgentId === agent.paperAgentId && a.operations.some(op => ["build_now", "reuse"].includes(op.decision)))) return agent;
        try {
          const current = loadPaperAgentRegistration(projectRoot, String(agent.paperAgentId));
          const valid = current.manifestSha256 === agent.manifestSha256 && current.executableMethodReady;
          return { ...agent, executableMethodStatus: valid ? "validated" : "blocked", methodToolNames: valid ? current.manifest.executableMethod?.toolNames ?? [] : [] };
        } catch { return { ...agent, executableMethodStatus: "blocked", methodToolNames: [] }; }
      });
      const preparation = methodPreparationStatus({ ...state, paperAgents: methodAgents });
      if (state.methodAssessmentRequired && (preparation.missingPaperAgentIds.length || preparation.pendingTools.length)) {
        throw new Error(`Paper method preparation is unfinished. Use bioproblem_record_method_assessment for missing papers or finish/register planned tools; record partial/defer with real blockers when needed. Missing assessments: ${preparation.missingPaperAgentIds.join(", ") || "none"}; pending tools: ${preparation.pendingTools.map(p => `${p.paperAgentId}/${p.toolName}`).join(", ") || "none"}. Read summary.methodPreparation. No fixed method count is required.`);
      }
      const sourceCapabilities = new Map<string, { paperAgentId: string; manifestSha256: string }>();
      const references: Array<{ key: string; sourceRecordId: string; text: string }> = [];
      const cite = (id: string, description: string) => {
        let reference = references.find((item) => item.key === `${id}:${description}`);
        if (!reference) {
          reference = { key: `${id}:${description}`, sourceRecordId: id, text: `[来源 ${references.length + 1}] ${description}` };
          references.push(reference);
        }
        return `[来源 ${references.indexOf(reference) + 1}]`;
      };
      const labels: Record<string, string> = { supports: "支持", partly_supports: "部分支持", refutes: "反驳", unclear: "尚不明确",
        locator_pending_review: "定位待核对", candidate_only: "尚无具体定位", in_scope: "研究问题范围内", out_of_scope: "研究问题范围外",
        uncertain: "尚不确定", pending_context_review: "背景适用性待复核", applicable: "适用", not_applicable: "不适用",
        current_candidate: "背景适用性未单独确认", no_direct_evidence: "未找到直接证据", package_incomplete: "材料不完整", evidence_found: "已提取候选证据" };
      const sourceLink = (source: string, title: string) => {
        const pmid = source.match(/^PMID:(\d+)$/i);
        const doi = source.replace(/^doi:/i, "");
        const url = pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid[1]}/` : /^10\.\d{4,9}\//.test(doi) ? `https://doi.org/${doi}` : /^https?:\/\//.test(source) ? source : undefined;
        return url ? `[${title}](${url})` : title;
      };
      const statements = params.statements.map((entry) => {
        validateStatementOwnership(state, entry);
        const claim = state.claims.find((item) => item.claimId === entry.claimId);
        if (!claim) throw new Error(`Unknown Claim ID: ${entry.claimId}.`);
        if (/(?:cl_|ev_|run_)[a-f0-9]{4,32}/.test(entry.text)) throw new Error("Internal identifiers must not appear in user-facing statement text.");
        const { evidenceIds, toolRunIds } = statementSourceIds(entry);
        if (!evidenceIds.length && !toolRunIds.length && entry.use !== "evidence_gap") {
          throw new Error(`Statement requires a persisted source binding: ${entry.claimId}.`);
        }
        if (entry.use === "current_support" && !evidenceIds.length) throw new Error("ToolRuns cannot serve as affirmative biological support; use method_result for this computation's output with its ToolRun IDs.");
        const citations = evidenceIds.map((id) => {
          const evidence = state.evidence.find((item) => item.evidenceId === id);
          if (!evidence) throw new Error(`Unknown Evidence ID: ${id}.`);
          if (evidence.recordStatus === "superseded") throw new Error(`Evidence is superseded: ${id}.`);
          const view = state.claimContext.find((item) => item.claimId === evidence.claimId)!;
          if (entry.use === "current_support") {
            if (evidence.locatorStatus === "candidate_only") throw new Error(`Current support requires located Evidence: ${id}.`);
            if (!state.contextEligibleEvidenceIds.includes(id)) throw new Error(`Evidence is not context-eligible for current support: ${id}.`);
            if (evidence.paperAgentStatus === "no_direct_evidence" || !["supports", "partly_supports"].includes(evidence.proposedStance)) {
              throw new Error(`Evidence cannot provide affirmative support: ${id}.`);
            }
          }
          if (evidence.sourceType === "paper") {
              const sourceAgent = paperSourceKeys(evidence.sourceId).map((key) => preparedSources.get(key)).find(Boolean);
              if (!sourceAgent) throw new Error(`Current paper support requires a registered resource-ready Paper Agent with unchanged hashes; prepare and register this selected paper first: ${evidence.sourceId}.`);
              const queries = (sourceAgent.paperQueries ?? []) as PaperQueryRecord[];
              if (!queries.some((query) => query.status === "completed" && query.contextVersion === state.contextVersion
                && query.manifestSha256 === sourceAgent.manifestSha256 && query.claimIds.includes(evidence.claimId))) {
                throw new Error(`Current paper support requires an observed completed paper-agent query for this Claim and current context; spawn with MODE: query, one Problem ID/package path and relevant Claim IDs, then observe native completion/bg_wait/status (or Web UI get_result): ${evidence.claimId}; ${evidence.sourceId}.`);
              }
              sourceCapabilities.set(String(sourceAgent.paperAgentId), { paperAgentId: String(sourceAgent.paperAgentId),
                manifestSha256: String(sourceAgent.manifestSha256) });
          }
          const applicability = view.evidence.find((item) => item.evidenceId === id)?.applicability ?? "pending_context_review";
          const agent = paperSourceKeys(evidence.sourceId).map((key) => preparedSources.get(key)).find(Boolean);
          const sourceRun = evidence.sourceType === "tool" ? state.toolRuns.find((item) => item.toolRunId === evidence.sourceId) : undefined;
          const normalizedSource = evidence.sourceId.replaceAll("\\", "/");
          const localOutput = evidence.sourceType === "tool" && normalizedSource.startsWith(`.bioproblem/workspaces/${state.problemId}/`);
          const title = sourceRun ? `方法输出：${(sourceRun.query as Record<string, unknown> | undefined)?.toolName ?? "本次分析"}`
            : localOutput ? `方法输出：${normalizedSource.split("/").pop()}`
              : evidence.sourceType === "user" ? "用户提供的研究背景与材料"
              : String(agent?.title ?? evidence.sourceId.replace(/^package:/, "材料："));
          const outputLink = localOutput && !normalizedSource.split("/").includes("..") && existsSync(resolve(projectRoot, normalizedSource))
            ? `[${title}](<${resolve(projectRoot, normalizedSource).replaceAll("\\", "/")}>)` : undefined;
          const locator = evidence.locator?.replace(/\.bioproblem[\\/]workspaces[\\/]bp_[a-f0-9]{32}[\\/]/g, "本次分析/")
            .replace(/(?:cl_|ev_|run_|bp_)[a-f0-9]{4,32}/g, "本次运行");
          const limitations = (evidence.limitations ?? []).map((text) => text.replace(/(?:cl_|ev_|run_|bp_)[a-f0-9]{4,32}/g, "本次记录"));
          const sourceNotes = [];
          if (evidence.locatorStatus === "locator_pending_review") sourceNotes.push(labels[evidence.locatorStatus]);
          if (view.scope !== "in_scope") sourceNotes.push(labels[view.scope] ?? view.scope);
          if (applicability !== "applicable") sourceNotes.push(labels[applicability] ?? applicability);
          if (evidence.paperAgentStatus === "no_direct_evidence" || evidence.paperAgentStatus === "package_incomplete") {
            sourceNotes.push(labels[evidence.paperAgentStatus]);
          }
          if (agent?.evidenceResourceAssurance === "legacy_review_declared") sourceNotes.push("历史资源");
          if (limitations.length) sourceNotes.push(`限制：${limitations.join("；")}`);
          return cite(id, `${sourceRun ? title : outputLink ?? sourceLink(evidence.sourceId, title)}${locator ? ` — ${locator}` : ""}${sourceNotes.length ? `；${sourceNotes.join("；")}` : ""}`);
        });
        citations.push(...toolRunIds.map((id) => {
          const run = state.toolRuns.find((item) => item.toolRunId === id);
          if (!run) throw new Error(`Unknown ToolRun ID: ${id}.`);
          const query = (run.query ?? {}) as Record<string, unknown>;
          const method = run.operation === "paper_method";
          const geneName = query.geneName ?? query.gene_name;
          const data = (run.data ?? {}) as Record<string, unknown>;
          const geneId = run.source === "NCBI Gene" && /^\d+$/.test(String(data.uid)) ? String(data.uid) : undefined;
          const sourceUrl = geneId ? `https://www.ncbi.nlm.nih.gov/gene/${geneId}` : String(run.sourceUrl ?? "");
          const methodAgent = state.paperAgents?.find((agent) => agent.paperAgentId === query.paperAgentId);
          const title = method ? `方法执行：${methodAgent?.title ? `${methodAgent.title} — ` : ""}${query.toolName ?? "论文方法"}` : `数据库/检索：${run.source ?? run.operation ?? "查询"}${geneName ? `，${geneName}` : ""}${geneId ? `（Gene ID: ${geneId}）` : ""}${query.species ? `，${query.species}` : ""}${query.term ? `，${query.term}` : ""}`;
          const artifacts = method ? verifiedMethodOutputs(state, run) : [];
          const outputs = artifacts.map((artifact, index) => `[${artifact.path.split(/[\\/]/).pop() || `输出文件 ${index + 1}`}](<${resolve(projectRoot, artifact.path).replaceAll("\\", "/")}>)`).join("、");
          const contextLabel = Number.isInteger(run.contextVersion) && run.contextVersion !== state.contextVersion
            ? `背景版本 v${run.contextVersion}` : "";
          const failed = ["error", "failed"].includes(String(run.status));
          return cite(id, `${sourceLink(sourceUrl, title)}${contextLabel ? `；${contextLabel}` : ""}${failed ? "；执行失败" : ""}${outputs ? `；${outputs}` : ""}`);
        }));
        const text = entry.use === "evidence_gap" ? `现有材料尚不足以判断：${claim.text}。`
          : entry.use === "inference" ? entry.text.replace(/^\s*推断[：:]\s*/u, "") : entry.text;
        const citationSuffix = citations.length ? ` ${citations.join(" ")}` : "";
        const { review: _review, ...statement } = entry;
        return { ...statement, renderedText: `${text}${citationSuffix}` };
      });
      if (deliveryContract) validateDeliveryCoverage(deliveryContract, params.deliveryReview ?? [],
        statements.map(entry => ({ text: entry.renderedText, use: entry.use })));
      const fingerprint = reviewSourceFingerprint(persistedState as unknown as Record<string, unknown>);
      const newReplyChecks: ProblemState["explanationReviews"] = [];
      if (state.verificationPolicy) for (const entry of params.statements) {
        const { review: reviewInput, ...statement } = entry;
        const statementHash = statementFingerprint(statement);
        if (state.explanationReviews?.some(review => review.mode === "one_pass_reply"
          && review.sourceFingerprint === fingerprint
          && review.statementFingerprint === statementHash)) continue;
        if (!reviewInput) throw new Error("Add one concise source check to each new final statement in this reply preparation.");
        const review: OnePassReplyReviewInput = { statement, ...reviewInput };
        validateOnePassReplyReview(review);
        newReplyChecks.push({ reviewId: `review_${randomUUID().replaceAll("-", "")}`, mode: "one_pass_reply",
          sourceFingerprint: fingerprint, statementFingerprint: statementHash, contextVersion: state.contextVersion,
          recordedAt: new Date().toISOString(), review });
      }
      if ((persistDeliveryContract || newReplyChecks.length) && !internalSubtask) {
        await updateProblem(params.problemId, latest => {
          if (latest.contextVersion !== state.contextVersion
            || reviewSourceFingerprint(latest as unknown as Record<string, unknown>) !== fingerprint) {
            throw new Error("Research sources or context changed while preparing the answer; reread current state and prepare it again.");
          }
          if (persistDeliveryContract && deliveryContract) {
            const existing = (latest.deliveryContracts ??= []).find(item => item.inputEventId === deliveryContract!.inputEventId
              && item.contextVersion === deliveryContract!.contextVersion);
            if (existing && JSON.stringify(existing.items) !== JSON.stringify(deliveryContract.items)) {
              throw new Error("The current input's delivery contract changed during reply preparation.");
            }
            if (!existing) latest.deliveryContracts.push(deliveryContract);
          }
          const reviews = latest.explanationReviews ??= [];
          for (const review of newReplyChecks) if (!reviews.some(saved => saved.sourceFingerprint === review.sourceFingerprint
            && saved.statementFingerprint === review.statementFingerprint)) reviews.push(review);
          if (newReplyChecks.length) latest.verificationPolicy = "one_pass_reply_v1";
        });
      }
      const replyState = newReplyChecks.length || persistDeliveryContract ? readProblem(params.problemId) : persistedState;
      const renderedStatements = statements.map((entry) => entry.renderedText).join("\n\n");
      const sourceSection = references.length ? `\n\n来源：\n${references.map((entry) => entry.text).join("\n")}` : "";
      const receipt = { problemId: state.problemId, contextVersion: state.contextVersion, stateSha256: stateFingerprint(replyState),
        ...(deliveryContract ? { deliveryContractId: deliveryContract.contractId } : {}),
        ...(params.deliveryReview ? { deliveryReview: params.deliveryReview } : {}),
        sourceCapabilities: [...sourceCapabilities.values()], summary: state.summary, semanticValidation: false,
        limitation: "Bindings are checked; statements, figure comparisons and locator accuracy still require source review. Do not append unbound scientific assertions.",
        statements, references, renderedText: `${renderedStatements}${sourceSection}` };
      return result(params.detail === "full" ? receipt : { problemId: receipt.problemId, contextVersion: receipt.contextVersion,
        deliverySummary: receipt.deliveryReview ? { requests: receipt.deliveryReview.length, blocked: receipt.deliveryReview.filter(item => item.status === "blocked").length } : undefined,
        stateSha256: receipt.stateSha256, statementCount: statements.length, referenceCount: references.length,
        semanticValidation: false, limitation: receipt.limitation, renderedText: receipt.renderedText }, { replyReceipt: receipt });
    },
  });

  pi.registerTool({
    name: "bioproblem_create_claim",
    label: "Create ProblemUnderstander Claim",
    description: "Create an open research Claim without attaching evidence, so evidence review and method runs can share the same Claim ID.",
    parameters: Type.Object({
      problemId: Type.String(),
      text: Type.String({ minLength: 1, maxLength: 2_000 }),
    }),
    async execute(_toolCallId, params) {
      const claim: ClaimRecord = {
        claimId: `cl_${randomUUID().replaceAll("-", "")}`,
        text: params.text,
        status: "open" as const,
        createdAt: new Date().toISOString(),
      };
      await updateProblem(params.problemId, (state) => {
        claim.contextVersion = state.contextVersion;
        state.claims.push(claim);
      });
      return result(claim, { problemId: params.problemId, claimId: claim.claimId });
    },
  });

  pi.registerTool({
    name: "bioproblem_review_claim_context",
    label: "Review Claim Context",
    description: "Record a provisional scope/applicability assessment for a Claim at the exact current context version. Assess every active linked Evidence with a reason. Preserve all source records and review history; do not approve locators or settle the Claim.",
    parameters: Type.Object({
      problemId: Type.String(), claimId: Type.String(), contextVersion: Type.Integer({ minimum: 1 }),
      scope: Type.Union([Type.Literal("in_scope"), Type.Literal("out_of_scope"), Type.Literal("uncertain")]),
      reason: Type.String({ minLength: 1, maxLength: 2_000 }),
      evidenceAssessments: Type.Array(Type.Object({
        evidenceId: Type.String(),
        applicability: Type.Union([Type.Literal("applicable"), Type.Literal("not_applicable"), Type.Literal("uncertain")]),
        reason: Type.String({ minLength: 1, maxLength: 2_000 }),
      }), { maxItems: 1_000 }),
    }),
    async execute(_toolCallId, params) {
      const review = await updateProblem(params.problemId, (state) => {
        if (params.contextVersion !== state.contextVersion) throw new Error("Review must use the current context version.");
        const claim = state.claims.find((item) => item.claimId === params.claimId);
        if (!claim) throw new Error(`Unknown Claim ID: ${params.claimId}.`);
        const activeIds = state.evidence.filter((item) => item.claimId === params.claimId && item.recordStatus !== "superseded").map((item) => item.evidenceId);
        const assessedIds = params.evidenceAssessments.map((item) => item.evidenceId);
        if (assessedIds.length !== activeIds.length || new Set(assessedIds).size !== assessedIds.length || assessedIds.some((id) => !activeIds.includes(id))) {
          throw new Error("Review must assess every active Evidence of this Claim exactly once and no other record.");
        }
        const entry = { contextVersion: params.contextVersion, scope: params.scope, reason: params.reason,
          evidenceAssessments: params.evidenceAssessments, reviewedAt: new Date().toISOString() };
        (claim.contextReviews ??= []).push(entry);
        return entry;
      });
      return result({ claimId: params.claimId, review }, { problemId: params.problemId, claimId: params.claimId });
    },
  });

  pi.registerTool({
    name: "bioproblem_create_paper_agent_build_task",
    label: "Create Paper Agent Build Task",
    description: "Build a reusable project-level paper resource and/or method. Optional Problem/Claims record its origin; publication is independent of problem binding. First inspect existing published capabilities.",
    parameters: Type.Object({
      problemId: Type.Optional(Type.String()),
      paperAgentId: Type.String({ minLength: 1, maxLength: 128 }),
      paperId: Type.String({ minLength: 1, maxLength: 500 }),
      title: Type.String({ minLength: 1, maxLength: 1_000 }),
      paperReference: Type.String({ minLength: 1, maxLength: 1_000 }),
      repositoryUrl: Type.Optional(Type.String({ maxLength: 2_000 })),
      sourceRevision: Type.Optional(Type.String({ maxLength: 256 })),
      claimIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { maxItems: 100 })),
      capabilities: Type.Array(Type.Union([Type.Literal("paper_resources"), Type.Literal("method_tools")]), { minItems: 1, maxItems: 2 }),
    }),
    async execute(_toolCallId, params) {
      const state = params.problemId ? readProblem(params.problemId) : undefined;
      const claimIds = params.claimIds ?? [];
      const missingClaims = claimIds.filter((claimId) => !state?.claims.some((claim) => claim.claimId === claimId));
      if (missingClaims.length) throw new Error(`Unknown Claim IDs: ${missingClaims.join(", ")}.`);
      const task = createPaperAgentBuildTask(projectRoot, { ...params, claimIds });
      return result(task, {
        problemId: state?.problemId,
        taskId: task.taskId,
        taskPath: `.bioproblem/paper-agent-builds/${task.taskId}/task.json`,
      });
    },
  });

  pi.registerTool({
    name: "bioproblem_read_paper_agent_build_task",
    label: "Read Paper Agent Build Task",
    description: "Read the saved stages, blockers, and artifacts of a Paper Agent build task.",
    parameters: Type.Object({ problemId: Type.Optional(Type.String()), taskId: Type.String() }),
    async execute(_toolCallId, params) {
      const task = readPaperAgentBuildTask(projectRoot, params.taskId);
      if (params.problemId) readProblem(params.problemId);
      return result(task, { problemId: task.problemId, taskId: task.taskId });
    },
  });

  pi.registerTool({
    name: "bioproblem_update_paper_agent_build_stage",
    label: "Update Paper Agent Build Stage",
    description: "Record a Paper Agent build-stage status, reason, and saved artifacts for later review and resumption.",
    parameters: Type.Object({
      problemId: Type.Optional(Type.String()),
      taskId: Type.String(),
      stage: Type.Union([
        Type.Literal("source_discovery"),
        Type.Literal("paper_resource_preparation"),
        Type.Literal("paper_resource_review"),
        Type.Literal("method_repository_review"),
        Type.Literal("reference_execution"),
        Type.Literal("method_tool_adaptation"),
        Type.Literal("independent_review"),
        Type.Literal("runtime_validation"),
      ]),
      status: Type.Union([
        Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("passed"), Type.Literal("blocked"), Type.Literal("failed"),
      ]),
      summary: Type.Optional(Type.String({ maxLength: 4_000 })),
      artifactPaths: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 1_000 }), { maxItems: 100 })),
    }),
    async execute(_toolCallId, params) {
      if (params.problemId) readProblem(params.problemId);
      const task = updatePaperAgentBuildStage(projectRoot, {
        taskId: params.taskId,
        stage: params.stage as PaperAgentBuildStage,
        status: params.status as Exclude<PaperAgentBuildStageStatus, "not_requested">,
        summary: params.summary ?? "",
        artifactPaths: params.artifactPaths ?? [],
      });
      return result(task, { problemId: task.problemId, taskId: task.taskId, overallStatus: task.overallStatus });
    },
  });

  pi.registerTool({
    name: "bioproblem_publish_paper_agent",
    label: "Publish Paper Capability",
    description: "Publish verified static resources/dynamic methods once to the project capability library. Does not create or change any Problem, Claim, Evidence or query.",
    parameters: Type.Object({ paperAgentId: Type.String({ minLength: 1, maxLength: 128 }),
      buildTaskIds: Type.Array(Type.String(), { minItems: 1, maxItems: 8 }) }),
    async execute(_toolCallId, params) {
      return result(publishPaperCapability(projectRoot, params.paperAgentId, params.buildTaskIds), { paperAgentId: params.paperAgentId });
    },
  });

  pi.registerTool({
    name: "bioproblem_list_paper_agents",
    label: "Find Reusable Paper Capabilities",
    description: "Find published, currently verified project capabilities without reading other Problems. Reuse matching resources/methods before building. Set includeMethodSchemas=true to read input schemas from hash-verified MCP acceptance reports instead of searching implementation source. Missing schemas are reported explicitly. Empty means no published matching capability, not no paper exists.",
    parameters: Type.Object({ paperId: Type.Optional(Type.String({ maxLength: 500 })),
      includeMethodSchemas: Type.Optional(Type.Boolean()) }),
    async execute(_toolCallId, params) {
      return result({ capabilities: listPublishedPaperCapabilities(projectRoot, params.paperId, params.includeMethodSchemas) }, {});
    },
  });

  pi.registerTool({
    name: "bioproblem_register_paper_agent",
    label: "Register Paper Agent",
    description: "Bind an existing published paper capability to this Problem without rebuilding or copying another Problem's Claims, Evidence or queries. Legacy local builds remain supported. New/changed resources require source_indexed; structural checks do not validate scientific interpretation.",
    parameters: Type.Object({ problemId: Type.String(), paperAgentId: Type.String({ minLength: 1, maxLength: 128 }) }),
    async execute(_toolCallId, params) {
      const registration = loadPaperAgentRegistration(projectRoot, params.paperAgentId);
      const existingState = readProblem(params.problemId);
      const existingRegistration = existingState.paperAgents?.find((item) => item.paperAgentId === params.paperAgentId);
      const registrationChanged = !existingRegistration || existingRegistration.manifestSha256 !== registration.manifestSha256;
      const published = existsSync(resolve(dirname(registration.manifestPath), "capability-publication.json"));
      const { hasResourceBuildTask, hasMethodBuildTask, resourceBuildError, methodBuildError } = paperBuildErrors(params.problemId, params.paperAgentId);
      if (!published && registrationChanged && registration.manifest.evidenceResource && !hasResourceBuildTask) {
        throw new Error("A new evidence resource requires a matching persistent Paper Agent build task before registration.");
      }
      if (registrationChanged && registration.manifest.evidenceResource && registration.manifest.evidenceResource.status !== "source_indexed") {
        throw new Error("New or changed evidence resource registration requires source_indexed with verified original/derived hashes and locator ranges; review declarations do not establish semantic review.");
      }
      if (!published && registrationChanged && registration.manifest.executableMethod && !hasMethodBuildTask) {
        throw new Error("A new executable method requires a matching persistent Paper Agent build task before registration.");
      }
      const evidenceResourceReady = registration.evidenceResourceReady && !resourceBuildError;
      const executableMethodReady = registration.executableMethodReady && !methodBuildError;
      if (!evidenceResourceReady && !executableMethodReady) {
        throw new Error(
          resourceBuildError ?? methodBuildError ?? registration.evidenceResourceError ?? registration.executableMethodError ?? "Paper Agent has no verified capability.",
        );
      }
      const savedRegistration = {
        paperAgentId: registration.manifest.paperAgentId,
        paperId: registration.manifest.paperId,
        title: registration.manifest.title,
        version: registration.manifest.version,
        manifestSha256: registration.manifestSha256,
        evidenceResourceStatus: registration.manifest.evidenceResource
          ? (evidenceResourceReady ? "ready" : "blocked")
          : "not_provided",
        evidenceResourceError: registration.evidenceResourceError ?? resourceBuildError,
        evidenceResourceAssurance: evidenceResourceReady ? registration.evidenceResourceAssurance : undefined,
        executableMethodStatus: registration.manifest.executableMethod
          ? (executableMethodReady ? "validated" : "blocked")
          : "not_provided",
        executableMethodError: registration.executableMethodError ?? methodBuildError,
        methodToolNames: executableMethodReady ? registration.manifest.executableMethod?.toolNames ?? [] : [],
        registeredAt: new Date().toISOString(),
      };
      await updateProblem(params.problemId, (state) => {
        state.paperAgents ??= [];
        const index = state.paperAgents.findIndex((item) => item.paperAgentId === registration.manifest.paperAgentId);
        if (index === -1) state.paperAgents.push(savedRegistration);
        else state.paperAgents[index] = { ...savedRegistration, ...(state.paperAgents[index].paperQueries
          ? { paperQueries: state.paperAgents[index].paperQueries } : {}) };
      });
      return result(savedRegistration, { problemId: params.problemId, paperAgentId: savedRegistration.paperAgentId });
    },
  });

  pi.registerTool({
    name: "bioproblem_run_paper_method",
    label: "Run Paper Method Tool",
    description: "Run a registered paper method, or reuse an identical completed run after checking current input, method and output hashes. Reuse associates the original run with the requested Claims; it is not a new scientific execution. Set forceNew only for an intentional repeat. Large results are previews with full archived outputs. Problem inputs in inputFiles are relative to this Problem's inputs/ and must match logical file arguments.",
    parameters: Type.Object({
      problemId: Type.String(),
      paperAgentId: Type.String({ minLength: 1, maxLength: 128 }),
      toolName: Type.String({ minLength: 1, maxLength: 64 }),
      claimIds: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { minItems: 1, maxItems: 100 }),
      argumentsJson: Type.String({
        maxLength: 100_000,
        description: "JSON object of the paper method's arguments. For a file argument, use the same logical filename listed in inputFiles; ProblemUnderstander maps it to the mounted container path.",
      }),
      forceNew: Type.Optional(Type.Boolean({ description: "Intentionally rerun even if identical verified outputs exist." })),
      inputFiles: Type.Optional(Type.Array(Type.String({
        minLength: 1,
        maxLength: 1_000,
        description: "Relative paths are resolved under this Problem's inputs/ directory, such as public/pbmc.h5ad. Do not include inputs/ and do not pass host or container absolute paths.",
      }), {
        maxItems: 20,
        description: "Problem inputs mounted into the method container. Use relative paths under the active Problem's inputs/ directory.",
      })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const state = readProblem(params.problemId);
      const missingClaims = params.claimIds.filter((claimId) => !state.claims.some((claim) => claim.claimId === claimId));
      if (missingClaims.length) throw new Error(`Unknown Claim IDs: ${missingClaims.join(", ")}.`);
      const savedRegistration = (state.paperAgents ?? []).find((item) => item.paperAgentId === params.paperAgentId);
      if (!savedRegistration) throw new Error("Register this Paper Agent with the current ProblemUnderstander before running its tools.");
      if (savedRegistration.executableMethodStatus !== "validated") {
        throw new Error(`Registered method capability is unavailable: ${savedRegistration.executableMethodError ?? savedRegistration.executableMethodStatus}.`);
      }
      const { methodBuildError } = paperBuildErrors(params.problemId, params.paperAgentId);
      if (methodBuildError) throw new Error(methodBuildError);

      const registration = loadPaperAgentRegistration(projectRoot, params.paperAgentId);
      if (savedRegistration.manifestSha256 !== registration.manifestSha256) {
        throw new Error("Paper Agent manifest changed after registration; register it again before running a method.");
      }
      const method = registration.manifest.executableMethod;
      if (!method) throw new Error("This Paper Agent does not declare executable methods.");

      const activeModel = ctx.model;
      if (!activeModel || activeModel.api !== "openai-completions") {
        throw new Error("Paper-method runs require an active OpenAI-compatible chat-completions model.");
      }
      let methodArguments: Record<string, unknown>;
      try {
        const parsed = JSON.parse(params.argumentsJson) as unknown;
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("argumentsJson must encode a JSON object.");
        }
        methodArguments = parsed as Record<string, unknown>;
      } catch (error) {
        throw new Error(`Invalid method arguments: ${error instanceof Error ? error.message : String(error)}`);
      }
      const inputFiles = params.inputFiles ?? [];
      const toolRunId = `run_${randomUUID().replaceAll("-", "")}`;
      let methodRunDirectory: string | undefined;
      const validationReportPath = `.bioproblem/paper-agents/${params.paperAgentId}/validation-report.json`;
      const validation = registration.validationReport;
      const runQuery = {
        paperAgentId: params.paperAgentId,
        paperId: registration.manifest.paperId,
        agentVersion: registration.manifest.version,
        model: { provider: activeModel.provider, modelId: activeModel.id },
        toolName: params.toolName,
        arguments: methodArguments,
        inputFilesRequested: [...inputFiles],
        inputFiles: [] as Array<Record<string, unknown>>,
      };
      const run: Record<string, unknown> = {
        toolRunId,
        operation: "paper_method",
        status: "running",
        contextVersion: state.contextVersion,
        source: "paper_method",
        sourceUrl: validation?.sourceRepository ?? "",
        observedAt: new Date().toISOString(),
        problemId: state.problemId,
        claimIds: [...params.claimIds],
        query: runQuery,
        provenance: {
          manifestSha256: registration.manifestSha256,
          sourceRepository: validation?.sourceRepository ?? "",
          sourceRevision: method.sourceRevision,
          dockerImageDigest: method.dockerImageDigest,
          validationReportPath,
          validationReportSha256: method.validationReportSha256,
          comparisonReports: validation?.toolResults
            .filter((tool) => tool.toolName === params.toolName)
            .map((tool) => ({ path: tool.comparisonReportPath, sha256: tool.comparisonReportSha256 })) ?? [],
          independentVerification: validation?.independentVerification ?? null,
        },
        outputArtifacts: [],
      };
      if (!registration.executableMethodReady || !validation || !method.toolNames.includes(params.toolName)) {
        throw new Error("Requested method must be declared and currently validated before execution or reuse.");
      }
      let inputMounts: PaperMethodInputMount[] = [];
      let inputError: unknown;
      try {
        inputMounts = resolveProblemInputs(state.problemId, inputFiles);
        runQuery.inputFiles = await Promise.all(inputMounts.map(async mount => ({ path: mount.logicalName,
          sizeBytes: statSync(mount.path).size, sha256: await sha256File(mount.path), containerPath: mount.containerPath })));
      } catch (error) { inputError = error; }
      if (!params.forceNew && !inputError) {
        let reused: Record<string, unknown> | undefined;
        await updateProblem(state.problemId, latest => {
          if (latest.contextVersion !== state.contextVersion || !latest.paperAgents?.some(agent =>
            agent.paperAgentId === params.paperAgentId && agent.manifestSha256 === registration.manifestSha256)) {
            throw new Error("Context or method registration changed before reuse.");
          }
          if (params.claimIds.some(id => !latest.claims.some(claim => claim.claimId === id))) throw new Error("Reuse Claims must exist in this Problem.");
          reused = matchingMethodRun(latest.toolRuns, run, candidate => verifiedMethodOutputs(latest, candidate));
          if (!reused) return;
          reused.claimIds = [...new Set([...(reused.claimIds as string[] ?? []), ...params.claimIds])];
          const associations = (reused.reuseAssociations ??= []) as Array<Record<string, unknown>>;
          associations.push({ recordedAt: new Date().toISOString(), contextVersion: latest.contextVersion,
            claimIds: [...params.claimIds], reason: "Identical method, model, arguments and input hashes; original output integrity verified.",
            newScientificExecution: false });
        });
        if (reused) return result({ toolRunId: reused.toolRunId, status: "completed", execution: "reused",
          newScientificExecution: false, outputArtifacts: reused.outputArtifacts,
          notice: "Use the original verified outputs; this association did not execute the method again." },
        { problemId: state.problemId, toolRunId: reused.toolRunId });
      }
      const modelApiKey = await ctx.modelRegistry.getApiKeyForProvider(activeModel.provider);
      if (!modelApiKey) throw new Error(`Pi has no API credential available for the active provider '${activeModel.provider}'.`);
      const methodModel = { provider: activeModel.provider, modelId: activeModel.id, baseUrl: activeModel.baseUrl, apiKey: modelApiKey };
      await updateProblem(state.problemId, (latest) => {
        const latestMissingClaims = params.claimIds.filter((claimId) => !latest.claims.some((claim) => claim.claimId === claimId));
        if (latestMissingClaims.length) throw new Error(`Unknown Claim IDs: ${latestMissingClaims.join(", ")}.`);
        const currentRegistration = (latest.paperAgents ?? []).find((item) => item.paperAgentId === params.paperAgentId);
        if (!currentRegistration || currentRegistration.manifestSha256 !== registration.manifestSha256) {
          throw new Error("Paper Agent registration changed before the method run was recorded.");
        }
        latest.toolRuns.push(run);
      });

      const persistRun = async () => await updateProblem(state.problemId, (latest) => {
        const savedRun = latest.toolRuns.find((item) => item.toolRunId === toolRunId);
        if (!savedRun) throw new Error(`Method ToolRun disappeared before completion: ${toolRunId}.`);
        Object.assign(savedRun, run);
      });

      try {
        if (inputError) throw inputError;
        if (savedRegistration.executableMethodStatus !== "validated" || !registration.executableMethodReady || !validation) {
          throw new Error(registration.executableMethodError ?? "Method validation report is not ready.");
        }
        if (!method.toolNames.includes(params.toolName)) throw new Error("Tool is not declared by this Paper Agent.");
        const runDirectory = createPaperMethodRunDirectory(state.problemId, toolRunId);
        methodRunDirectory = runDirectory;
        const runtimeResult = await runPaperMethodTool({
          paperAgentId: params.paperAgentId,
          method,
          toolName: params.toolName,
          arguments: methodArguments,
          inputMounts,
          runDirectory,
          model: methodModel,
          signal,
        });
        const mcpResult = runtimeResult.result as { isError?: boolean } | undefined;
        run.status = mcpResult?.isError ? "failed" : "completed";
        run.result = runtimeResult.result;
        run.runtime = {
          dockerEngineVersion: runtimeResult.dockerEngineVersion,
          mcpServerName: runtimeResult.serverName,
          declaredToolNames: runtimeResult.declaredToolNames,
          model: runtimeResult.model,
          isolation: runtimeResult.isolation,
        };
        if (mcpResult?.isError) run.error = "Method MCP tool returned isError=true.";
        run.outputArtifacts = await collectPaperMethodArtifacts(runDirectory, `.bioproblem/workspaces/${state.problemId}/method-runs/${toolRunId}`);
        const view = paperMethodResultView(runtimeResult.result, runDirectory, `.bioproblem/workspaces/${state.problemId}/method-runs/${toolRunId}`);
        run.rawResultArtifact = view.archive;
        run.finishedAt = new Date().toISOString();
        await persistRun();
        return result({ toolRunId, status: run.status, result: view.result, outputArtifacts: run.outputArtifacts }, {
          problemId: state.problemId,
          toolRunId,
        });
      } catch (error) {
        run.status = error instanceof PaperMethodRuntimeUnavailableError ? "blocked" : "failed";
        run.error = error instanceof Error ? error.message : String(error);
        if (methodRunDirectory && existsSync(methodRunDirectory)) {
          try {
            run.outputArtifacts = await collectPaperMethodArtifacts(methodRunDirectory, `.bioproblem/workspaces/${state.problemId}/method-runs/${toolRunId}`);
          } catch (artifactError) {
            run.artifactError = artifactError instanceof Error ? artifactError.message : String(artifactError);
          }
        }
        run.finishedAt = new Date().toISOString();
        await persistRun();
        return result({ toolRunId, status: run.status, error: run.error, outputArtifacts: run.outputArtifacts }, {
          problemId: state.problemId,
          toolRunId,
        });
      }
    },
  });

  pi.registerTool({
    name: "bioproblem_export_report",
    label: "Export ProblemUnderstander Report",
    description: "Export the current prepared source-bound reply as a readable research report. Prepare the reply first. Use audience=audit only for an explicitly requested full internal ledger.",
    parameters: Type.Object({ problemId: Type.String(), audience: Type.Optional(Type.Union([Type.Literal("researcher"), Type.Literal("audit")])) }),
    async execute(_toolCallId, params) {
      const state = readProblem(params.problemId);
      const generatedAt = new Date().toISOString();
      let reportText: string;
      if (params.audience === "audit") {
        reportText = renderReport(state, generatedAt);
      } else {
        if (!replyReceipt || replyReceipt.problemId !== state.problemId) {
          throw new Error("Prepare a source-bound reply before exporting a researcher report.");
        }
        if (replyReceipt.stateSha256 !== stateFingerprint(state) || replyReceipt.contextVersion !== state.contextVersion) {
          throw new Error("Prepared reply is stale; prepare again using the current research state.");
        }
        const sources = [...new Set(readyPaperSources(state).values())];
        if (!replyReceipt.sourceCapabilities.every((item) => sources.some((source) =>
          source.paperAgentId === item.paperAgentId && source.manifestSha256 === item.manifestSha256))) {
          throw new Error("Prepared reply source capabilities changed; prepare again.");
        }
        for (const statement of replyReceipt.statements) validateStatementOwnership(state, statement);
        for (const id of replyReceipt.statements.flatMap((entry) => statementSourceIds(entry).toolRunIds)) {
          const run = state.toolRuns.find((item) => item.toolRunId === id);
          if (run?.operation === "paper_method") verifiedMethodOutputs(state, run);
        }
        reportText = ["# ProblemUnderstander 阶段报告", "", `生成时间：${generatedAt}`, "",
          ...replyReceipt.statements.flatMap((entry) => [entry.renderedText, ""]),
          "## 来源与定位", "", ...replyReceipt.references.flatMap((entry) => [entry.text, ""]),
          "本报告保存本次已准备的答复；来源绑定不代表独立语义核验，研究可继续推进。", ""].join("\n");
      }
      const reportId = `report_${randomUUID().replaceAll("-", "")}`;
      const reportDirectory = resolve(workspaceRoot, state.problemId, "reports");
      const reportPath = resolve(reportDirectory, `${reportId}.md`);
      mkdirSync(reportDirectory, { recursive: true });
      writeFileSync(reportPath, reportText, { flag: "wx" });
      return result(
        { problemId: state.problemId, reportId, reportPath, generatedAt },
        { problemId: state.problemId, reportId, reportPath },
      );
    },
  });

  pi.registerTool({
    name: "bioproblem_update_context",
    label: "Update ProblemUnderstander Context",
    description: "Persist changed scientific conditions from the current input and optionally revise the question, preserving prior versions. Store durable research facts only; keep turn-only workflow instructions out of scientific context. Review affected Claims/Evidence after updating.",
    parameters: Type.Object({
      problemId: Type.String(),
      facts: Type.Array(Type.Object({
        key: Type.String({ minLength: 1, maxLength: 120 }),
        value: Type.String({ minLength: 1, maxLength: 2_000 }),
        source: Type.Union([Type.Literal("user"), Type.Literal("file"), Type.Literal("agent_inference")]),
      }), { minItems: 1, maxItems: 100 }),
      revisedQuestion: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
    }),
    async execute(_toolCallId, params) {
      const updated = await updateProblem(params.problemId, (state) => {
        state.contextVersion += 1;
        const facts = params.facts.map((fact) => newFact(fact, activeInputOrigin));
        for (const fact of facts) {
          state.contextFacts = state.contextFacts.filter((current) => current.key !== fact.key || current.source !== fact.source);
          state.contextFacts.push(fact);
        }
        if (params.revisedQuestion) state.question = params.revisedQuestion;
        state.contextHistory.push({
          version: state.contextVersion,
          recordedAt: new Date().toISOString(),
          reason: "context_updated",
          revisedQuestion: params.revisedQuestion ?? null,
          facts,
        });
        return { contextVersion: state.contextVersion, contextFacts: state.contextFacts, question: state.question };
      });
      if (pendingContextChange?.problemId === params.problemId) {
        pi.appendEntry("bioproblem_context_change_applied", { ...pendingContextChange, contextVersion: updated.contextVersion });
        pendingContextChange = undefined;
      }
      return result({ problemId: params.problemId, ...updated });
    },
  });

  pi.registerTool({
    name: "bio_database_query",
    label: "Query Biological Databases",
    description: "Run a supported biological database operation and persist its source, query, result, status, context version, and optional Claim links with the current ProblemUnderstander. Include claimIds for any query that may support a scientific answer or be cited as a process trace for a Claim. A query trace does not prove that evidence is absent. For europepmc_fulltext_search, term and 1–12 locatorTerms are required; the operation filters to accessible full text, while locatorTerms only locate passages and do not filter candidate papers.",
    parameters: Type.Object({
      problemId: Type.String(),
      claimIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { maxItems: 40 })),
      operation: Type.Union([
        Type.Literal("gene_summary"), Type.Literal("gene_enrichment"), Type.Literal("pathway"),
        Type.Literal("complex"), Type.Literal("interactions"), Type.Literal("disease"),
        Type.Literal("domain"), Type.Literal("pubmed_candidates"), Type.Literal("europepmc_fulltext_search"),
      ]),
      geneName: Type.Optional(Type.String({ maxLength: 200, description: "Single gene for gene_summary, disease, domain, or interactions." })),
      geneSet: Type.Optional(Type.String({ maxLength: 4_000, description: "Comma-separated genes for enrichment, pathway, complex and interactions; overrides geneName for interactions." })),
      species: Type.Optional(Type.Union([Type.Literal("Homo"), Type.Literal("Mus")])),
      term: Type.Optional(Type.String({ maxLength: 1_000, description: "Literature search query: use a compact biomedical query, not the full natural-language question. For a gene-centered search, start with the exact gene symbol and at most one context term; broaden once if there are no hits." })),
      maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "For Europe PMC, prefer 4 or fewer: only four open-access full texts are scanned per call." })),
      locatorTerms: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { minItems: 1, maxItems: 12, description: "Required for europepmc_fulltext_search; 1–12 short strings used only to locate passages after candidate retrieval, not to filter candidate papers. Include the target gene and key context terms when useful." })),
    }),
    async execute(_toolCallId, params) {
      validateDatabaseQueryParams(params);
      const stateAtQuery = readProblem(params.problemId);
      const claimIds = [...new Set(params.claimIds ?? [])];
      if (claimIds.length !== (params.claimIds ?? []).length) throw new Error("claimIds must not contain duplicates.");
      const unknownClaims = claimIds.filter((claimId) => !stateAtQuery.claims.some((claim) => claim.claimId === claimId));
      if (unknownClaims.length) throw new Error(`Unknown Claim IDs: ${unknownClaims.join(", ")}.`);
      const query = {
        operation: params.operation,
        gene_name: params.geneName,
        gene_set: params.geneSet,
        species: params.species,
        term: params.term,
        max_results: params.maxResults,
        locator_terms: params.locatorTerms,
      };
      const apiResult = await runDatabaseAdapter(query);
      const toolRunId = `run_${randomUUID().replaceAll("-", "")}`;
      await updateProblem(params.problemId, (state) => {
        state.toolRuns.push({ toolRunId, contextVersion: stateAtQuery.contextVersion, claimIds,
          observedAt: new Date().toISOString(), query, ...apiResult });
      });
      return result({ toolRunId, ...apiResult }, { problemId: params.problemId, toolRunId });
    },
  });

  pi.registerTool({
    name: "bioproblem_record_evidence",
    label: "Record Claim Evidence",
    description: "Link an evidence candidate to a Claim with its source ID and locator. Locator presence is recorded as pending review, never as independently verified support.",
    parameters: Type.Object({
      problemId: Type.String(),
      claimId: Type.Optional(Type.String()),
      claimText: Type.String({ minLength: 1, maxLength: 2_000 }),
      evidenceText: Type.String({ minLength: 1, maxLength: 8_000 }),
      sourceType: Type.Union([Type.Literal("paper"), Type.Literal("database"), Type.Literal("tool"), Type.Literal("user")]),
      sourceId: Type.String({ minLength: 1, maxLength: 500 }),
      locator: Type.Optional(Type.String({ maxLength: 1_000 })),
      locatorType: Type.Optional(Type.String({ maxLength: 80 })),
      proposedStance: Type.Union([Type.Literal("supports"), Type.Literal("partly_supports"), Type.Literal("refutes"), Type.Literal("unclear")]),
      paperAgentStatus: Type.Optional(Type.Union([
        Type.Literal("evidence_found"), Type.Literal("no_direct_evidence"), Type.Literal("package_incomplete"),
      ])),
      experimentContext: Type.Optional(Type.String({ maxLength: 2_000 })),
      limitations: Type.Optional(Type.Array(Type.String({ maxLength: 1_000 }), { maxItems: 30 })),
    }),
    async execute(_toolCallId, params) {
      const paperAgentStatus = validatePaperAgentStatus(params.paperAgentStatus);
      const claimId = params.claimId || `cl_${randomUUID().replaceAll("-", "")}`;
      const evidence: EvidenceRecord = {
        evidenceId: `ev_${randomUUID().replaceAll("-", "")}`,
        claimId,
        evidenceText: params.evidenceText,
        sourceType: params.sourceType,
        sourceId: params.sourceId,
        locator: params.locator ?? "",
        locatorType: params.locatorType ?? "unspecified",
        locatorStatus: params.locator ? "locator_pending_review" : "candidate_only",
        proposedStance: params.proposedStance,
        paperAgentStatus,
        experimentContext: params.experimentContext ?? "",
        limitations: params.limitations ?? [],
        recordedAt: new Date().toISOString(),
        recordStatus: "active",
      };
      const saved = await updateProblem(params.problemId, (state) => {
        const existingClaim = state.claims.some((claim) => claim.claimId === claimId);
        if (params.claimId && !existingClaim) throw new Error(`Unknown Claim ID: ${params.claimId}.`);
        const duplicate = state.evidence.find((item) => item.recordStatus !== "superseded"
          && item.contextVersion === state.contextVersion
          && item.claimId === evidence.claimId
          && item.sourceType === evidence.sourceType
          && item.sourceId === evidence.sourceId
          && item.evidenceText === evidence.evidenceText
          && item.locator === evidence.locator
          && item.locatorType === evidence.locatorType
          && item.proposedStance === evidence.proposedStance
          && item.paperAgentStatus === evidence.paperAgentStatus
          && item.experimentContext === evidence.experimentContext
          && JSON.stringify(item.limitations ?? []) === JSON.stringify(evidence.limitations));
        if (duplicate) return { evidence: duplicate, deduplicated: true };
        if (!existingClaim) {
          state.claims.push({ claimId, text: params.claimText, status: "open", contextVersion: state.contextVersion, createdAt: new Date().toISOString() });
        }
        evidence.contextVersion = state.contextVersion;
        state.evidence.push(evidence);
        return { evidence, deduplicated: false };
      });
      return result({ claimId, ...saved }, { problemId: params.problemId, evidenceId: saved.evidence.evidenceId });
    },
  });

  pi.registerTool({
    name: "bioproblem_supersede_evidence",
    label: "Supersede Claim Evidence",
    description: "Mark a mistaken or obsolete evidence record as superseded by a corrected record while retaining both records and the reason in the audit trail.",
    parameters: Type.Object({
      problemId: Type.String(),
      evidenceId: Type.String({ minLength: 1, maxLength: 128 }),
      replacementEvidenceId: Type.String({ minLength: 1, maxLength: 128 }),
      reason: Type.String({ minLength: 1, maxLength: 2_000 }),
    }),
    async execute(_toolCallId, params) {
      const resultRecord = await updateProblem(params.problemId, (state) => {
        const evidence = state.evidence.find((item) => item.evidenceId === params.evidenceId);
        if (!evidence) throw new Error(`Unknown Evidence ID: ${params.evidenceId}.`);
        const replacement = state.evidence.find((item) => item.evidenceId === params.replacementEvidenceId);
        if (!replacement) throw new Error(`Unknown replacement Evidence ID: ${params.replacementEvidenceId}.`);
        if (evidence.evidenceId === replacement.evidenceId) throw new Error("An Evidence record cannot supersede itself.");
        if (evidence.claimId !== replacement.claimId) throw new Error("The old and replacement Evidence records must reference the same Claim.");
        if (evidence.recordStatus === "superseded") throw new Error("Evidence is already superseded; use the current active record.");
        if (replacement.recordStatus === "superseded") throw new Error("The replacement Evidence record is not active.");
        const supersededAt = new Date().toISOString();
        evidence.recordStatus = "superseded";
        evidence.supersededByEvidenceId = replacement.evidenceId;
        evidence.supersessionReason = params.reason;
        evidence.supersededAt = supersededAt;
        return { evidenceId: evidence.evidenceId, replacementEvidenceId: replacement.evidenceId, supersededAt };
      });
      return result(resultRecord, { problemId: params.problemId, evidenceId: resultRecord.evidenceId });
    },
  });
}
