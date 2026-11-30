import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import {
  buildPaperMethodDockerLaunch,
  createPaperMethodModelGateway,
} from "../src/bioproblem/paper_agents/model_gateway.ts";

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

test("gateway forwards OpenAI-compatible requests with pinned model and host-side credentials", async () => {
  let captured;
  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    captured = {
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      choices: [{
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup", arguments: "{}" } }],
        },
      }],
    }));
  });
  const upstreamPort = await listen(upstream);
  const gateway = await createPaperMethodModelGateway({
    apiKey: "real-provider-secret",
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    modelId: "deepseek-flash",
    provider: "deepseek",
  });

  try {
    const response = await fetch(`${gateway.hostBaseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${gateway.proxyToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "caller-selected-model",
        messages: [
          { role: "user", content: "hello" },
          { role: "assistant", content: null, function_call: { name: "lookup", arguments: "{}" } },
          { role: "function", name: "lookup", content: "result" },
        ],
        functions: [{ name: "lookup", parameters: { type: "object", properties: {} } }],
      }),
    });
    assert.equal(response.status, 200);
    const legacyResult = await response.json();
    assert.deepEqual(legacyResult.choices[0].message.function_call, { name: "lookup", arguments: "{}" });
    assert.equal(legacyResult.choices[0].finish_reason, "function_call");
    assert.deepEqual(captured, {
      method: "POST",
      url: "/v1/chat/completions",
      authorization: "Bearer real-provider-secret",
      body: {
        model: "deepseek-flash",
        messages: [
          { role: "user", content: "hello" },
          {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "bioproblem_legacy_call_1",
              type: "function",
              function: { name: "lookup", arguments: "{}" },
            }],
          },
          { role: "tool", content: "result", tool_call_id: "bioproblem_legacy_call_1" },
        ],
        tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object", properties: {} } } }],
        tool_choice: "auto",
        thinking: { type: "disabled" },
        max_tokens: 8192,
      },
    });
    assert.equal(gateway.containerBaseUrl.startsWith("http://host.docker.internal:"), true);
    assert.equal(gateway.containerBaseUrl.includes("real-provider-secret"), false);
    assert.equal(gateway.proxyToken.includes("real-provider-secret"), false);
  } finally {
    await gateway.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("gateway rejects missing tokens and non-chat-completion paths", async () => {
  const upstream = createServer((_request, response) => response.end("unexpected"));
  const upstreamPort = await listen(upstream);
  const gateway = await createPaperMethodModelGateway({
    apiKey: "real-provider-secret",
    baseUrl: `http://127.0.0.1:${upstreamPort}`,
    modelId: "deepseek-flash",
  });

  try {
    const unauthorized = await fetch(`${gateway.hostBaseUrl}/chat/completions`, { method: "POST" });
    assert.equal(unauthorized.status, 401);
    const forbiddenPath = await fetch(`${gateway.hostBaseUrl}/models`, {
      headers: { authorization: `Bearer ${gateway.proxyToken}` },
    });
    assert.equal(forbiddenPath.status, 404);
  } finally {
    await gateway.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("Docker launch enables bridge networking without putting the provider key in arguments or container env", () => {
  const launch = buildPaperMethodDockerLaunch({
    dockerImageDigest: `sha256:${"a".repeat(64)}`,
    containerIdPath: "C:/run/container.cid",
    outputDirectory: "C:/run/output",
    inputMounts: [],
    gateway: {
      containerBaseUrl: "http://host.docker.internal:43127/v1",
      proxyToken: "temporary-container-token",
    },
    provider: "deepseek",
    modelId: "deepseek-flash",
  });

  assert.ok(launch.args.includes("--network=bridge"));
  assert.ok(launch.args.includes("host.docker.internal:host-gateway"));
  assert.ok(launch.args.includes("--memory=12g"));
  assert.ok(launch.args.includes("--cpus=4"));
  assert.ok(!launch.args.includes("--network=none"));
  assert.ok(launch.args.includes("type=bind,source=C:/run/output,target=/bioproblem/exported-output"));
  assert.ok(launch.args.includes("/bioproblem/output:rw,noexec,nosuid,size=503316480"));
  const forwardedEnvironment = launch.args.flatMap((value, index) =>
    value === "--env" ? [launch.args[index + 1]] : [],
  );
  assert.deepEqual(forwardedEnvironment, [
    "BIOPROBLEM_OPENAI_API_KEY",
    "BIOPROBLEM_OPENAI_BASE_URL",
    "BIOPROBLEM_OPENAI_MODEL",
    "BIOPROBLEM_LLM_PROVIDER",
    "NUMBA_CACHE_DIR",
    "MPLCONFIGDIR",
  ]);
  assert.equal(launch.args.includes("temporary-container-token"), false);
  assert.equal(launch.env.BIOPROBLEM_OPENAI_API_KEY, "temporary-container-token");
  assert.equal(launch.env.BIOPROBLEM_OPENAI_BASE_URL, "http://host.docker.internal:43127/v1");
  assert.equal(launch.env.BIOPROBLEM_OPENAI_MODEL, "deepseek-flash");
  assert.equal(launch.env.BIOPROBLEM_LLM_PROVIDER, "deepseek");
  assert.equal(JSON.stringify(launch.args).includes("real-provider-secret"), false);
  assert.equal(JSON.stringify(launch.env).includes("real-provider-secret"), false);
});
