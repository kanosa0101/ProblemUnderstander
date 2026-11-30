import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_COMPLETION_REQUESTS = 512;
const MAX_COMPLETION_TOKENS = 8192;

export interface PaperMethodModelGateway {
  containerBaseUrl: string;
  hostBaseUrl: string;
  proxyToken: string;
  close(): Promise<void>;
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.writeHead(statusCode, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of request) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) return undefined;
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

function authorized(request: IncomingMessage, expectedToken: string): boolean {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(expectedToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function completionUrl(baseUrl: string): URL {
  const base = new URL(baseUrl);
  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new Error("The configured model endpoint must use HTTP or HTTPS.");
  }
  base.pathname = `${base.pathname.replace(/\/+$/u, "")}/chat/completions`;
  base.search = "";
  base.hash = "";
  return base;
}

function readRequestUrl(request: IncomingMessage): URL | undefined {
  try {
    return new URL(request.url ?? "/", "http://paper-method.local");
  } catch {
    return undefined;
  }
}

function translateLegacyFunctionRequest(payload: Record<string, unknown>): {
  body: Record<string, unknown>;
  expectsLegacyFunctionResponse: boolean;
} {
  if (!Array.isArray(payload.functions) || Array.isArray(payload.tools)) {
    return { body: payload, expectsLegacyFunctionResponse: false };
  }
  const toolIdsByName = new Map<string, string>();
  let nextToolId = 0;
  const messages = Array.isArray(payload.messages) ? payload.messages.map((rawMessage) => {
    if (rawMessage === null || typeof rawMessage !== "object" || Array.isArray(rawMessage)) return rawMessage;
    const message = rawMessage as Record<string, unknown>;
    if (message.role === "assistant" && message.function_call && typeof message.function_call === "object") {
      const functionCall = message.function_call as Record<string, unknown>;
      const functionName = typeof functionCall.name === "string" ? functionCall.name : "function";
      const id = `bioproblem_legacy_call_${++nextToolId}`;
      toolIdsByName.set(functionName, id);
      const { function_call: _functionCall, ...rest } = message;
      return {
        ...rest,
        tool_calls: [{ id, type: "function", function: functionCall }],
      };
    }
    if (message.role === "function") {
      const functionName = typeof message.name === "string" ? message.name : "function";
      const id = toolIdsByName.get(functionName);
      if (id) {
        const { name: _name, ...rest } = message;
        return { ...rest, role: "tool", tool_call_id: id };
      }
      return { role: "user", content: `Result from ${functionName}: ${String(message.content ?? "")}` };
    }
    return message;
  }) : payload.messages;
  const tools = (payload.functions as unknown[]).map((functionSpec) => ({ type: "function", function: functionSpec }));
  const { functions: _functions, function_call: _functionCall, ...rest } = payload;
  return {
    body: {
      ...rest,
      messages,
      tools,
      tool_choice: payload.function_call ?? "auto",
    },
    expectsLegacyFunctionResponse: true,
  };
}

function translateLegacyFunctionResponse(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const result = value as Record<string, unknown>;
  if (!Array.isArray(result.choices)) return value;
  return {
    ...result,
    choices: result.choices.map((rawChoice) => {
      if (rawChoice === null || typeof rawChoice !== "object" || Array.isArray(rawChoice)) return rawChoice;
      const choice = rawChoice as Record<string, unknown>;
      if (choice.message === null || typeof choice.message !== "object" || Array.isArray(choice.message)) return choice;
      const message = choice.message as Record<string, unknown>;
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      const firstCall = calls[0] as Record<string, unknown> | undefined;
      if (!firstCall || firstCall.function === null || typeof firstCall.function !== "object") return choice;
      const { tool_calls: _toolCalls, ...restMessage } = message;
      return {
        ...choice,
        finish_reason: "function_call",
        message: { ...restMessage, function_call: firstCall.function },
      };
    }),
  };
}

export async function createPaperMethodModelGateway(options: {
  apiKey: string;
  baseUrl: string;
  modelId: string;
  provider?: string;
}): Promise<PaperMethodModelGateway> {
  if (!options.apiKey) throw new Error("The active Pi model has no API credential available for a paper-method run.");
  if (!options.modelId || /[\r\n]/u.test(options.modelId)) throw new Error("The active Pi model has an invalid identifier.");
  const upstreamUrl = completionUrl(options.baseUrl);
  const proxyToken = randomBytes(32).toString("base64url");
  let requestCount = 0;

  const server = createServer(async (request, response) => {
    const requestUrl = readRequestUrl(request);
    if (request.method !== "POST" || requestUrl?.pathname !== "/v1/chat/completions") {
      sendJson(response, 404, { error: { message: "Unsupported model-gateway route." } });
      return;
    }
    if (!authorized(request, proxyToken)) {
      sendJson(response, 401, { error: { message: "Unauthorized model-gateway request." } });
      return;
    }
    if (requestCount >= MAX_COMPLETION_REQUESTS) {
      sendJson(response, 429, { error: { message: "Paper-method model-call limit reached." } });
      return;
    }
    const payload = await readJsonBody(request);
    if (!payload || !Array.isArray(payload.messages)) {
      sendJson(response, 400, { error: { message: "Expected a JSON chat-completions request." } });
      return;
    }

    requestCount += 1;
    const translated = translateLegacyFunctionRequest(payload);
    const boundedPayload = {
      ...translated.body,
      model: options.modelId,
      ...(translated.expectsLegacyFunctionResponse && options.provider === "deepseek"
        ? { thinking: { type: "disabled" } }
        : {}),
      max_tokens: Math.min(
        typeof payload.max_tokens === "number" && Number.isFinite(payload.max_tokens) && payload.max_tokens > 0
          ? Math.floor(payload.max_tokens)
          : 8192,
        MAX_COMPLETION_TOKENS,
      ),
    };
    try {
      const upstream = await fetch(upstreamUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(boundedPayload),
        signal: request.signal,
      });
      const contentType = upstream.headers.get("content-type") ?? "application/json";
      response.writeHead(upstream.status, {
        "content-type": contentType,
        ...(upstream.headers.get("cache-control") ? { "cache-control": upstream.headers.get("cache-control")! } : {}),
      });
      if (!upstream.body) {
        response.end();
        return;
      }
      if (translated.expectsLegacyFunctionResponse && contentType.includes("application/json")) {
        const body = await upstream.json() as unknown;
        response.end(JSON.stringify(translateLegacyFunctionResponse(body)));
        return;
      }
      for await (const chunk of upstream.body) response.write(chunk);
      response.end();
    } catch {
      if (!response.headersSent) sendJson(response, 502, { error: { message: "Model provider request failed." } });
      else response.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("Could not determine the temporary model-gateway port.");
  }
  return {
    hostBaseUrl: `http://127.0.0.1:${address.port}/v1`,
    containerBaseUrl: `http://host.docker.internal:${address.port}/v1`,
    proxyToken,
    close: async () => await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

export function buildPaperMethodDockerLaunch(options: {
  dockerImageDigest: string;
  containerIdPath: string;
  outputDirectory: string;
  inputMounts: Array<{ path: string; containerPath: string }>;
  gateway: Pick<PaperMethodModelGateway, "containerBaseUrl" | "proxyToken">;
  provider: string;
  modelId: string;
}): { args: string[]; env: Record<string, string> } {
  const args = [
    "run",
    "--interactive",
    "--pull=never",
    "--network=bridge",
    "--add-host",
    "host.docker.internal:host-gateway",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--memory=12g",
    "--cpus=4",
    "--pids-limit=256",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=256m",
    "--tmpfs",
    "/run:rw,noexec,nosuid,size=16m",
    "--tmpfs",
    `/bioproblem/output:rw,noexec,nosuid,size=${480 * 1024 * 1024}`,
    "--cidfile",
    options.containerIdPath,
  ];
  for (const name of [
    "BIOPROBLEM_OPENAI_API_KEY",
    "BIOPROBLEM_OPENAI_BASE_URL",
    "BIOPROBLEM_OPENAI_MODEL",
    "BIOPROBLEM_LLM_PROVIDER",
    "NUMBA_CACHE_DIR",
    "MPLCONFIGDIR",
  ]) {
    args.push("--env", name);
  }
  for (const mount of options.inputMounts) {
    if (mount.path.includes(",") || /[\r\n]/u.test(mount.path)) {
      throw new Error("Input file path contains characters unsupported by the container mount syntax.");
    }
    args.push("--mount", `type=bind,source=${mount.path},target=${mount.containerPath},readonly`);
  }
  if (options.outputDirectory.includes(",") || /[\r\n]/u.test(options.outputDirectory)) {
    throw new Error("Method output path contains characters unsupported by the container mount syntax.");
  }
  args.push("--mount", `type=bind,source=${options.outputDirectory},target=/bioproblem/exported-output`);
  args.push(options.dockerImageDigest);
  return {
    args,
    env: {
      BIOPROBLEM_OPENAI_API_KEY: options.gateway.proxyToken,
      BIOPROBLEM_OPENAI_BASE_URL: options.gateway.containerBaseUrl,
      BIOPROBLEM_OPENAI_MODEL: options.modelId,
      BIOPROBLEM_LLM_PROVIDER: options.provider,
      NUMBA_CACHE_DIR: "/tmp/numba",
      MPLCONFIGDIR: "/tmp/matplotlib",
    },
  };
}
