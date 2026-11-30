import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadPaperAgentRegistration } from "./registry.ts";
import { readPaperAgentBuildTask, type PaperAgentBuildStage } from "./builder/task.ts";
import { methodWorkflowPolicy, verifyMethodWorkflow } from "../../../scripts/paper_method_workflow.mjs";

const stages: Record<string, PaperAgentBuildStage[]> = {
  paper_resources: ["source_discovery", "paper_resource_preparation", "paper_resource_review"],
  method_tools: ["source_discovery", "method_repository_review", "reference_execution", "method_tool_adaptation", "independent_review", "runtime_validation"],
};
type Capability = "paper_resources" | "method_tools";
interface Publication {
  schemaVersion: 1;
  paperAgentId: string;
  manifestSha256: string;
  capabilities: Record<Capability, boolean>;
  builds: Array<{ taskId: string; taskSha256: string; artifacts: Record<string, string> }>;
  publishedAt: string;
}
const hashFile = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function checkedBuild(root: string, taskId: string, paperAgentId: string, paperId: string, toolNames: string[] = []) {
  const task = readPaperAgentBuildTask(root, taskId);
  if (task.paperAgentId !== paperAgentId || task.paperId !== paperId) throw new Error("Build identity does not match this capability.");
  const artifacts: Record<string, string> = {};
  if (task.methodWorkflow === methodWorkflowPolicy && task.stages.runtime_validation.status === "passed") {
    const project = `.bioproblem/paper-agent-builds/${taskId}/method-project`;
    const report = verifyMethodWorkflow(resolve(root, project), "complete");
    if (JSON.stringify([...toolNames].sort()) !== JSON.stringify(report.exposed_tools)) {
      throw new Error("Published method inventory differs from the completed repository workflow.");
    }
    for (const file of ["reports/agent-runs.json", "reports/workflow-runtime.json"]) {
      artifacts[`${project}/${file}`] = hashFile(resolve(root, project, file));
    }
  }
  for (const stage of Object.values(task.stages)) for (const path of stage.artifactPaths) {
    const target = realpathSync(resolve(root, path));
    const store = realpathSync(resolve(root, ".bioproblem"));
    if (!target.startsWith(`${store}\\`) && !target.startsWith(`${store}/`)) throw new Error("Build artifact escapes the project store.");
    artifacts[path] = hashFile(target);
  }
  return { task, record: { taskId, taskSha256: hashFile(resolve(root, `.bioproblem/paper-agent-builds/${taskId}/task.json`)), artifacts } };
}

export function publishPaperCapability(root: string, paperAgentId: string, buildTaskIds: string[]): Publication {
  const registration = loadPaperAgentRegistration(root, paperAgentId);
  if (!buildTaskIds.length || new Set(buildTaskIds).size !== buildTaskIds.length) throw new Error("Publication needs unique completed build tasks.");
  const builds = buildTaskIds.map(id => checkedBuild(root, id, paperAgentId, registration.manifest.paperId, registration.manifest.executableMethod?.toolNames));
  const ready = (branch: Capability, verified: boolean) => verified && builds.some(({ task }) =>
    task.capabilities.includes(branch) && stages[branch].every(stage => task.stages[stage].status === "passed"));
  const capabilities = {
    paper_resources: ready("paper_resources", registration.evidenceResourceReady),
    method_tools: ready("method_tools", registration.executableMethodReady),
  };
  if (!capabilities.paper_resources && !capabilities.method_tools) {
    throw new Error(`No verified ready capability with passed build stages: ${registration.evidenceResourceError ?? registration.executableMethodError ?? "build incomplete"}`);
  }
  const publication: Publication = { schemaVersion: 1, paperAgentId, manifestSha256: registration.manifestSha256,
    capabilities, builds: builds.map(build => build.record), publishedAt: new Date().toISOString() };
  const path = resolve(dirname(registration.manifestPath), "capability-publication.json");
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(publication, null, 2)}\n`, { flag: "wx" });
  renameSync(temporary, path);
  return publication;
}

export function loadPublishedPaperCapability(root: string, paperAgentId: string): Publication | undefined {
  const registration = loadPaperAgentRegistration(root, paperAgentId);
  const path = resolve(dirname(registration.manifestPath), "capability-publication.json");
  if (!existsSync(path)) return undefined;
  if (dirname(realpathSync(path)) !== dirname(registration.manifestPath)) throw new Error("Capability publication escapes its directory.");
  const publication = JSON.parse(readFileSync(path, "utf8")) as Publication;
  if (publication.schemaVersion !== 1 || publication.paperAgentId !== paperAgentId || publication.manifestSha256 !== registration.manifestSha256) {
    throw new Error("Published capability manifest changed; verify and publish this version again.");
  }
  if (!Array.isArray(publication.builds) || !publication.builds.length) throw new Error("Published capability has no verified build.");
  const builds = publication.builds.map(saved => {
    const current = checkedBuild(root, saved.taskId, paperAgentId, registration.manifest.paperId, registration.manifest.executableMethod?.toolNames);
    if (current.record.taskSha256 !== saved.taskSha256 || JSON.stringify(current.record.artifacts) !== JSON.stringify(saved.artifacts)) {
      throw new Error("Published capability build or artifact hash changed; reverify before reuse.");
    }
    return current.task;
  });
  for (const branch of ["paper_resources", "method_tools"] as const) {
    if (!publication.capabilities?.[branch]) continue;
    const valid = branch === "paper_resources" ? registration.evidenceResourceReady : registration.executableMethodReady;
    if (!valid || !builds.some(task => task.capabilities.includes(branch) && stages[branch].every(stage => task.stages[stage].status === "passed"))) {
      throw new Error(`Published ${branch} is no longer verified or ready; source/validation hash or stages changed.`);
    }
  }
  if (!publication.capabilities?.paper_resources && !publication.capabilities?.method_tools) throw new Error("Publication has no ready capability.");
  return publication;
}

function publishedMethodSchemas(root: string, publication: Publication, toolNames: string[]) {
  const toolSchemas: Record<string, unknown> = Object.create(null);
  for (const build of publication.builds) for (const path of Object.keys(build.artifacts)) {
    if (!path.endsWith(".json")) continue;
    // Publication verification above checks these exact report bytes. Only expose
    // MCP input schemas, never acceptance cases, outputs or scientific answers.
    let report;
    try { report = JSON.parse(readFileSync(resolve(root, path), "utf8")); }
    catch { continue; }
    if (report?.success !== true || !report.schemas || typeof report.schemas !== "object") continue;
    for (const name of toolNames) {
      const input = report.schemas[name]?.input;
      if (!toolSchemas[name] && input && typeof input === "object" && !Array.isArray(input)) {
        toolSchemas[name] = { inputSchema: input, reportPath: path, reportSha256: build.artifacts[path] };
      }
    }
  }
  return { toolSchemas, missingSchemaToolNames: toolNames.filter(name => !toolSchemas[name]) };
}

export function listPublishedPaperCapabilities(root: string, paperId?: string, includeMethodSchemas = false) {
  const directory = resolve(root, ".bioproblem/paper-agents");
  if (!existsSync(directory)) return [];
  const capabilities = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const registration = loadPaperAgentRegistration(root, entry.name);
      if (paperId && registration.manifest.paperId !== paperId) continue;
      const published = loadPublishedPaperCapability(root, entry.name);
      if (published) capabilities.push({ paperAgentId: entry.name, paperId: registration.manifest.paperId,
        title: registration.manifest.title, version: registration.manifest.version,
        manifestSha256: published.manifestSha256, capabilities: published.capabilities,
        toolNames: published.capabilities.method_tools ? registration.manifest.executableMethod?.toolNames ?? [] : [],
        ...(includeMethodSchemas ? { manifestPath: registration.manifestPath,
          ...publishedMethodSchemas(root, published,
            published.capabilities.method_tools ? registration.manifest.executableMethod?.toolNames ?? [] : []) } : {}) });
    } catch { /* Unpublished, invalid or changed packages are not reusable capabilities. */ }
  }
  return capabilities;
}
