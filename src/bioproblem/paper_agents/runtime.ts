import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { extname, join } from "node:path";
import type { ExecutableMethodCapability } from "./manifest.ts";
import { createPaperMethodPredictionGateway, type PaperMethodPredictionGateway } from "./prediction_gateway.ts";
import {
  buildPaperMethodDockerLaunch,
  createPaperMethodModelGateway,
} from "./model_gateway.ts";

const MAX_METHOD_OUTPUT_TMPFS_BYTES = 480 * 1024 * 1024;
const MAX_METHOD_OUTPUT_EXPORT_BYTES = 512 * 1024 * 1024;
const DEFAULT_METHOD_TIMEOUT_MS = 1_850_000;

export function paperMethodInputContainerPath(logicalName: string, index: number): string {
  // Preserve compression/format detection while keeping mount names opaque.
  return `/bioproblem/inputs/input-${String(index + 1).padStart(2, "0")}${extname(logicalName)}`;
}

export interface PaperMethodInputMount {
  path: string;
  containerPath: string;
  logicalName: string;
}

export function bindPaperMethodInputArguments(
  value: Record<string, unknown>,
  inputMounts: PaperMethodInputMount[],
  inputSchema?: Record<string, unknown>,
): Record<string, unknown> {
  const paths = new Map(inputMounts.map((mount) => [mount.logicalName, mount.containerPath]));
  const bind = (item: unknown, key?: string): unknown => {
    if (key === "logical_name") return item;
    if (typeof item === "string") return paths.get(item) ?? item;
    if (Array.isArray(item)) return item.map((entry) => bind(entry));
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(Object.entries(item).map(([nestedKey, nested]) => [nestedKey, bind(nested, nestedKey)]));
    }
    return item;
  };
  const bound = bind(value) as Record<string, unknown>;
  const properties = inputSchema?.properties;
  if ((properties && typeof properties === "object" && Object.hasOwn(properties, "bioproblem_input_files"))
    || inputSchema?.additionalProperties === true) {
    bound.bioproblem_input_files = Object.fromEntries(paths);
  }
  return bound;
}

export interface PaperMethodRuntimeResult {
  result: unknown;
  serverName: string;
  dockerEngineVersion: string;
  declaredToolNames: string[];
  model: { provider: string; modelId: string };
  isolation: {
    network: "bridge";
    modelGateway: "temporary host-side OpenAI-compatible proxy";
    rootFilesystem: "read-only";
    capabilities: "dropped";
    memory: "6g";
    cpus: 2;
    pidsLimit: 256;
    outputFilesystem: "tmpfs";
    outputLimitBytes: number;
    outputExportFilesystem: "ToolRun bind mount";
    outputExportLimitBytes: number;
    inputFiles: Array<{ name: string; containerPath: string }>;
    externalServiceGateway?: "temporary host-side AlphaGenome gRPC proxy";
  };
}

export class PaperMethodRuntimeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaperMethodRuntimeUnavailableError";
  }
}

async function dockerEngineVersion(): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn("docker", ["info", "--format", "{{.ServerVersion}}"], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill(), 10_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout = `${stdout}${chunk}`.slice(-1_000); });
    child.stderr.on("data", (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-4_000); });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(new PaperMethodRuntimeUnavailableError(`Docker CLI is unavailable: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0 || !stdout.trim()) {
        reject(new PaperMethodRuntimeUnavailableError(`Docker engine is unavailable: ${stderr.trim() || `exit ${code}`}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

function readContainerId(path: string): string {
  if (!existsSync(path)) throw new Error("Docker did not write the method container ID.");
  const containerId = readFileSync(path, "utf8").trim();
  if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error("Docker wrote an invalid method container ID.");
  return containerId;
}

async function removeContainer(containerId: string): Promise<void> {
  const child = spawn("docker", ["rm", "-f", containerId], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-4_000); });
  const closed = once(child, "close").then(([code]) => {
    if (code !== 0 && !/no such container/iu.test(stderr)) {
      throw new Error(`Could not remove Paper Agent method container: ${stderr.trim() || `docker rm exited ${code}`}`);
    }
  });
  const timer = setTimeout(() => child.kill(), 10_000);
  try { await closed; } finally { clearTimeout(timer); }
}

export async function runPaperMethodTool(options: {
  paperAgentId: string;
  method: ExecutableMethodCapability;
  toolName: string;
  arguments: Record<string, unknown>;
  inputMounts: PaperMethodInputMount[];
  runDirectory: string;
  model: { provider: string; modelId: string; baseUrl: string; apiKey: string };
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<PaperMethodRuntimeResult> {
  const { paperAgentId, method, toolName, arguments: toolArguments, inputMounts, runDirectory, model } = options;
  if (!method.toolNames.includes(toolName)) throw new Error("Tool is not declared by this Paper Agent.");
  if (Object.hasOwn(toolArguments, "bioproblem_input_files")) {
    throw new Error("bioproblem_input_files is reserved for ProblemUnderstander input-file bindings.");
  }
  const engineVersion = await dockerEngineVersion();
  const containerIdPath = join(runDirectory, "container.cid");
  const outputDirectory = join(runDirectory, "output");
  mkdirSync(outputDirectory, { recursive: true });
  const gateway = await createPaperMethodModelGateway(model);
  let predictionGateway: PaperMethodPredictionGateway | undefined;
  let dockerLaunch: ReturnType<typeof buildPaperMethodDockerLaunch>;
  try {
    if (method.externalService === "alphagenome") predictionGateway = await createPaperMethodPredictionGateway();
    dockerLaunch = buildPaperMethodDockerLaunch({
      dockerImageDigest: method.dockerImageDigest,
      containerIdPath,
      outputDirectory,
      inputMounts,
      gateway,
      provider: model.provider,
      modelId: model.modelId,
    });
  } catch (error) {
    await Promise.allSettled([gateway.close(), predictionGateway?.close()]);
    throw error;
  }
  if (predictionGateway) {
    dockerLaunch.args.splice(dockerLaunch.args.length - 1, 0,
      "--env", "BIOPROBLEM_ALPHAGENOME_GRPC_ADDRESS",
      "--env", "BIOPROBLEM_ALPHAGENOME_GRPC_TOKEN");
    dockerLaunch.env.BIOPROBLEM_ALPHAGENOME_GRPC_ADDRESS = predictionGateway.containerAddress;
    dockerLaunch.env.BIOPROBLEM_ALPHAGENOME_GRPC_TOKEN = predictionGateway.proxyToken;
  }

  const client = new McpClient({
    name: `bioproblem-${paperAgentId.slice(0, 64)}`,
    version: "0.1.0",
    requestTimeoutMs: options.timeoutMs ?? DEFAULT_METHOD_TIMEOUT_MS,
  });
  const transport = new StdioTransport({
    command: "docker",
    args: dockerLaunch.args,
    env: dockerLaunch.env,
    stderr: "pipe",
    maxStderrBytes: 8_000,
  });
  let connected = false;
  let containerId: string | undefined;
  try {
    await client.connect(transport);
    connected = true;
    const serverTools = await client.listTools();
    const serverToolNames = new Set(serverTools.map((tool) => tool.name));
    const missingDeclaredTools = method.toolNames.filter((name) => !serverToolNames.has(name));
    if (missingDeclaredTools.length) {
      throw new Error(`Container MCP server is missing declared tools: ${missingDeclaredTools.join(", ")}.`);
    }

    const inputSchema = serverTools.find((tool) => tool.name === toolName)?.inputSchema;
    const boundArguments = bindPaperMethodInputArguments(toolArguments, inputMounts, inputSchema);
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) abortFromCaller();
    else options.signal?.addEventListener("abort", abortFromCaller, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error("Paper method timed out.")), options.timeoutMs ?? DEFAULT_METHOD_TIMEOUT_MS);
    let result: unknown;
    try {
      result = await client.callTool(
        toolName,
        boundArguments,
        { signal: controller.signal, timeoutMs: options.timeoutMs ?? DEFAULT_METHOD_TIMEOUT_MS },
      );
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abortFromCaller);
    }
    containerId = readContainerId(containerIdPath);

    return {
      result,
      serverName: client.serverInfo?.name ?? "unknown",
      dockerEngineVersion: engineVersion,
      declaredToolNames: method.toolNames,
      model: { provider: model.provider, modelId: model.modelId },
      isolation: {
        network: "bridge",
        modelGateway: "temporary host-side OpenAI-compatible proxy",
        rootFilesystem: "read-only",
        capabilities: "dropped",
        memory: "6g",
        cpus: 2,
        pidsLimit: 256,
        outputFilesystem: "tmpfs",
        outputLimitBytes: MAX_METHOD_OUTPUT_TMPFS_BYTES,
        outputExportFilesystem: "ToolRun bind mount",
        outputExportLimitBytes: MAX_METHOD_OUTPUT_EXPORT_BYTES,
        inputFiles: inputMounts.map((mount) => ({ name: mount.logicalName, containerPath: mount.containerPath })),
        ...(predictionGateway ? { externalServiceGateway: "temporary host-side AlphaGenome gRPC proxy" as const } : {}),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stderr = transport.stderr.trim();
    if (/dockerDesktopLinuxEngine|error during connect|cannot find the file specified|spawn docker ENOENT|no such image|pull access denied|image .* not found/iu.test(`${message} ${stderr}`)) {
      throw new PaperMethodRuntimeUnavailableError(`Docker engine is unavailable: ${stderr || message}`);
    }
    // A closed MCP stream alone hides import/cache failures; retain bounded diagnostics.
    const diagnostic = `${message}${stderr ? `\nContainer stderr:\n${stderr}` : ""}`
      .replaceAll(model.apiKey, "[provider credential redacted]")
      .replaceAll(gateway.proxyToken, "[gateway token redacted]");
    const redactedDiagnostic = predictionGateway
      ? diagnostic.replaceAll(predictionGateway.proxyToken, "[prediction gateway token redacted]")
      : diagnostic;
    throw new Error(redactedDiagnostic, { cause: error });
  } finally {
    let cleanupError: unknown;
    try {
      if (connected) await client.close();
      else await transport.close();
    } catch (error) {
      cleanupError = error;
    }
    if (!containerId && existsSync(containerIdPath)) {
      try { containerId = readContainerId(containerIdPath); } catch { /* Invalid IDs are never passed to Docker. */ }
    }
    if (containerId) {
      try { await removeContainer(containerId); } catch (error) { cleanupError ??= error; }
    }
    try { await gateway.close(); } catch (error) { cleanupError ??= error; }
    try { await predictionGateway?.close(); } catch (error) { cleanupError ??= error; }
    if (existsSync(containerIdPath)) {
      try { unlinkSync(containerIdPath); } catch (error) { cleanupError ??= error; }
    }
    if (cleanupError) throw cleanupError;
  }
}
