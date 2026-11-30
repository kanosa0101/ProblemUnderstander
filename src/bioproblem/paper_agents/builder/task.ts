import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { methodWorkflowPolicy, methodWorkflowGates, verifyMethodWorkflow } from "../../../../scripts/paper_method_workflow.mjs";

export const paperAgentBuildStages = [
  "source_discovery",
  "paper_resource_preparation",
  "paper_resource_review",
  "method_repository_review",
  "reference_execution",
  "method_tool_adaptation",
  "independent_review",
  "runtime_validation",
] as const;

export type PaperAgentBuildStage = (typeof paperAgentBuildStages)[number];
export type PaperAgentBuildStageStatus = "pending" | "in_progress" | "passed" | "blocked" | "failed" | "not_requested";
export type PaperAgentBuildStatus = "in_progress" | "ready" | "partial" | "blocked" | "failed";

const prerequisites: Record<PaperAgentBuildStage, PaperAgentBuildStage[]> = {
  source_discovery: [],
  paper_resource_preparation: ["source_discovery"],
  paper_resource_review: ["paper_resource_preparation"],
  method_repository_review: ["source_discovery"],
  reference_execution: ["method_repository_review"],
  method_tool_adaptation: ["reference_execution"],
  independent_review: ["method_tool_adaptation"],
  runtime_validation: ["independent_review"],
};

export interface PaperAgentBuildTask {
  schemaVersion: 1;
  methodWorkflow?: "repository_conversion_v1";
  taskId: string;
  problemId?: string;
  paperAgentId: string;
  paperId: string;
  title: string;
  paperReference: string;
  repositoryUrl?: string;
  sourceRevision?: string;
  claimIds: string[];
  capabilities: Array<"paper_resources" | "method_tools">;
  overallStatus: PaperAgentBuildStatus;
  stages: Record<PaperAgentBuildStage, {
    status: PaperAgentBuildStageStatus;
    summary: string;
    artifactPaths: string[];
    updatedAt?: string;
  }>;
  history: Array<{
    stage: PaperAgentBuildStage;
    status: PaperAgentBuildStageStatus;
    summary: string;
    artifactPaths: string[];
    recordedAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function buildsRoot(projectRoot: string): string {
  const root = realpathSync(projectRoot);
  const bioproblemDirectory = resolve(root, ".bioproblem");
  mkdirSync(bioproblemDirectory, { recursive: true });
  const realProblemUnderstanderDirectory = realpathSync(bioproblemDirectory);
  if (!within(root, realProblemUnderstanderDirectory)) throw new Error("ProblemUnderstander build-task store escapes the project.");
  const directory = resolve(realProblemUnderstanderDirectory, "paper-agent-builds");
  mkdirSync(directory, { recursive: true });
  const realDirectory = realpathSync(directory);
  if (!within(realProblemUnderstanderDirectory, realDirectory)) throw new Error("Paper Agent build-task directory escapes the ProblemUnderstander store.");
  return realDirectory;
}

function taskFile(projectRoot: string, taskId: string): string {
  if (!/^pab_[a-f0-9]{32}$/u.test(taskId)) throw new Error("Invalid Paper Agent build-task ID.");
  return resolve(buildsRoot(projectRoot), taskId, "task.json");
}

function saveTask(projectRoot: string, task: PaperAgentBuildTask): void {
  const path = taskFile(projectRoot, task.taskId);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(task, null, 2)}\n`, { flag: "wx" });
  renameSync(temporary, path);
}

function deriveStatus(task: PaperAgentBuildTask): PaperAgentBuildStatus {
  const resourceStages: PaperAgentBuildStage[] = ["source_discovery", "paper_resource_preparation", "paper_resource_review"];
  const methodStages: PaperAgentBuildStage[] = [
    "source_discovery", "method_repository_review", "reference_execution", "method_tool_adaptation", "independent_review", "runtime_validation",
  ];
  const requested = [
    ...(task.capabilities.includes("paper_resources") ? [resourceStages] : []),
    ...(task.capabilities.includes("method_tools") ? [methodStages] : []),
  ];
  const branchStatus = (stages: PaperAgentBuildStage[]): "ready" | "in_progress" | "blocked" | "failed" => {
    const statuses = stages.map((stage) => task.stages[stage].status);
    if (statuses.includes("failed")) return "failed";
    if (statuses.includes("blocked")) return "blocked";
    return statuses.every((status) => status === "passed") ? "ready" : "in_progress";
  };
  const statuses = requested.map(branchStatus);
  const readyCount = statuses.filter((status) => status === "ready").length;
  if (readyCount === statuses.length) return "ready";
  if (readyCount > 0) return statuses.some((status) => status === "in_progress") ? "in_progress" : "partial";
  if (statuses.some((status) => status === "in_progress")) return "in_progress";
  return statuses.includes("failed") ? "failed" : "blocked";
}

function validateArtifactPaths(projectRoot: string, artifactPaths: string[]): string[] {
  if (new Set(artifactPaths).size !== artifactPaths.length) throw new Error("Build-task artifact paths must be unique.");
  const root = realpathSync(projectRoot);
  const bioproblemRoot = realpathSync(resolve(root, ".bioproblem"));
  return artifactPaths.map((artifactPath) => {
    if (
      !artifactPath.startsWith(".bioproblem/") || artifactPath.includes("\\") ||
      artifactPath.split("/").some((segment) => !segment || segment === "." || segment === "..") || isAbsolute(artifactPath)
    ) {
      throw new Error("Build-task artifacts must be project-relative files inside .bioproblem/.");
    }
    const target = realpathSync(resolve(root, ...artifactPath.split("/")));
    if (!within(bioproblemRoot, target) || !statSync(target).isFile()) {
      throw new Error("Build-task artifacts must resolve to regular files inside .bioproblem/.");
    }
    return artifactPath;
  });
}

export function createPaperAgentBuildTask(projectRoot: string, input: {
  problemId?: string;
  paperAgentId: string;
  paperId: string;
  title: string;
  paperReference: string;
  repositoryUrl?: string;
  sourceRevision?: string;
  claimIds: string[];
  capabilities: Array<"paper_resources" | "method_tools">;
}): PaperAgentBuildTask {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(input.paperAgentId) || input.paperAgentId.includes("..")) {
    throw new Error("Invalid Paper Agent ID.");
  }
  if (input.capabilities.length === 0 || new Set(input.capabilities).size !== input.capabilities.length) {
    throw new Error("Select one or both unique Paper Agent capabilities.");
  }
  if (input.repositoryUrl) {
    let url: URL;
    try { url = new URL(input.repositoryUrl); } catch { throw new Error("Repository URL must be a credential-free HTTPS URL."); }
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) {
      throw new Error("Repository URL must be a credential-free HTTPS URL.");
    }
  }

  const now = new Date().toISOString();
  const taskId = `pab_${randomUUID().replaceAll("-", "")}`;
  const resourceRequested = input.capabilities.includes("paper_resources");
  const methodsRequested = input.capabilities.includes("method_tools");
  const stages = paperAgentBuildStages.map((stage) => ({
    stage,
    record: {
      status: stage.startsWith("paper_resource_") && !resourceRequested ||
        ["method_repository_review", "reference_execution", "method_tool_adaptation", "independent_review", "runtime_validation"].includes(stage) && !methodsRequested
        ? "not_requested" as const
        : "pending" as const,
      summary: "",
      artifactPaths: [],
    },
  })).reduce((records, item) => ({ ...records, [item.stage]: item.record }), {} as PaperAgentBuildTask["stages"]);
  const task: PaperAgentBuildTask = {
    schemaVersion: 1,
    ...(methodsRequested ? { methodWorkflow: methodWorkflowPolicy } : {}),
    taskId,
    problemId: input.problemId,
    paperAgentId: input.paperAgentId,
    paperId: input.paperId,
    title: input.title,
    paperReference: input.paperReference,
    repositoryUrl: input.repositoryUrl,
    sourceRevision: input.sourceRevision,
    claimIds: input.claimIds,
    capabilities: input.capabilities,
    overallStatus: "in_progress",
    stages,
    history: [],
    createdAt: now,
    updatedAt: now,
  };
  const directory = resolve(buildsRoot(projectRoot), taskId);
  mkdirSync(directory);
  saveTask(projectRoot, task);
  return task;
}

export function readPaperAgentBuildTask(projectRoot: string, taskId: string): PaperAgentBuildTask {
  const path = taskFile(projectRoot, taskId);
  const root = realpathSync(buildsRoot(projectRoot));
  const realDirectory = realpathSync(dirname(path));
  const realPath = realpathSync(path);
  if (!within(root, realDirectory) || !within(realDirectory, realPath) || !statSync(realPath).isFile()) {
    throw new Error("Paper Agent build task is outside its store.");
  }
  return JSON.parse(readFileSync(realPath, "utf8")) as PaperAgentBuildTask;
}

export function updatePaperAgentBuildStage(projectRoot: string, input: {
  taskId: string;
  stage: PaperAgentBuildStage;
  status: Exclude<PaperAgentBuildStageStatus, "not_requested">;
  summary: string;
  artifactPaths: string[];
}): PaperAgentBuildTask {
  const task = readPaperAgentBuildTask(projectRoot, input.taskId);
  if (!paperAgentBuildStages.includes(input.stage)) throw new Error("Unknown build-task stage.");
  if (task.stages[input.stage].status === "not_requested") throw new Error("This build-task stage was not requested.");
  if (input.status === "in_progress" || input.status === "passed") {
    const missing = prerequisites[input.stage].filter((stage) => task.stages[stage].status !== "passed");
    if (missing.length) throw new Error(`Complete prerequisite stage(s) first: ${missing.join(", ")}.`);
  }
  if (input.status === "passed" && input.artifactPaths.length === 0) {
    throw new Error("A passed build-task stage must reference at least one saved artifact.");
  }
  if ((input.status === "blocked" || input.status === "failed") && !input.summary.trim()) {
    throw new Error("Blocked or failed stages must record the reason.");
  }
  const artifactPaths = validateArtifactPaths(projectRoot, input.artifactPaths);
  const gate = methodWorkflowGates[input.stage];
  if (input.status === "passed" && task.methodWorkflow === methodWorkflowPolicy && gate) {
    verifyMethodWorkflow(resolve(dirname(taskFile(projectRoot, task.taskId)), "method-project"), gate);
  }
  const now = new Date().toISOString();
  // Any rewrite of an upstream checkpoint invalidates its downstream acceptance.
  // Keep old records in history; never let a new source/reference inherit old passes.
  const invalidated = new Set<PaperAgentBuildStage>([input.stage]);
  for (const stage of paperAgentBuildStages) {
    if (stage === input.stage || task.stages[stage].status === "not_requested") continue;
    if (prerequisites[stage].some((parent) => invalidated.has(parent))) {
      invalidated.add(stage);
      if (task.stages[stage].status !== "pending") {
        const summary = `Recheck required after ${input.stage} changed; prior artifacts remain in history.`;
        task.stages[stage] = { status: "pending", summary, artifactPaths: [], updatedAt: now };
        task.history.push({ stage, status: "pending", summary, artifactPaths: [], recordedAt: now });
      }
    }
  }
  task.stages[input.stage] = { status: input.status, summary: input.summary, artifactPaths, updatedAt: now };
  task.history.push({ stage: input.stage, status: input.status, summary: input.summary, artifactPaths, recordedAt: now });
  task.overallStatus = deriveStatus(task);
  task.updatedAt = now;
  saveTask(projectRoot, task);
  return task;
}
