import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { AuthStore } from "../../../src/pi-runtime/providers/auth-store.js";
import { ModelRegistry } from "../../../src/pi-runtime/providers/model-registry.js";
import { ProviderRegistry } from "../../../src/pi-runtime/providers/provider-registry.js";
import { UsageTracker } from "../../../src/pi-runtime/providers/usage.js";
import {
  FakeMcpAdapter,
  FakeMcpServer,
} from "../../../src/pi-runtime/integrations/fake-mcp.js";
import { renderDockerCommand } from "../../../src/pi-runtime/integrations/container.js";
import { JsonEventWriter } from "../../../src/pi-runtime/transport/json-events.js";
import { RpcServer } from "../../../src/pi-runtime/transport/rpc-server.js";
import { createAgentSession } from "../../../src/pi-runtime/transport/sdk.js";
import { createRuntimeApp } from "../../../projects/my-pi/src/app.js";
import { resolveConfig } from "../../../projects/my-pi/src/config/config.js";

export type LessonLogger = (...values: unknown[]) => void;

export interface IntegrationRuntimeExampleResult {
  provider: string;
  usageTotalTokens: number;
  jsonEventCount: number;
  rpcResponseCount: number;
  sdkEventCount: number;
  parallelReadResults: string[];
  mcpTool: string;
  containerNetwork: string;
  credentialsRequired: boolean;
}

class OfflineProvider implements ModelProvider {
  public async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "text-delta", text: "S14 offline response" };
    yield { type: "usage", inputTokens: 4, outputTokens: 3 };
    yield { type: "done", reason: "stop" };
  }
}

export function printUsage(): void {
  console.log(`S14 Integration Runtime

用法:
  npm run s14 -- --help
  npm run s14

本章在无凭据、离线、临时目录中演示 RuntimeApp 的 ProviderRegistry、UsageTracker、
JSON 输出、两次 JSON-RPC 请求、SDK subscription、parallel tools、fake MCP 和
container policy argv 渲染。核心 Agent Loop 不使用 MCP、sub-agent 或 plan mode。

真实 provider、Pi TUI 和 Docker/OpenShell 只属于手工 smoke 边界，默认命令不会访问网络、
读取凭据、启动 TUI、容器或子进程。`);
}

export async function runIntegrationRuntimeExample(
  log: LessonLogger = console.log,
): Promise<IntegrationRuntimeExampleResult> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-s14-workspace-"));
  const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-s14-sessions-"));
  const modelRegistry = new ModelRegistry([
    {
      provider: "offline",
      id: "fixture-model",
      capabilities: {
        inputTypes: ["text"],
        toolCalling: true,
        thinking: false,
        contextWindow: 4_096,
        maxTokens: 512,
        pricing: { inputPerMillion: 1, outputPerMillion: 2 },
      },
    },
  ]);
  const providerRegistry = new ProviderRegistry(
    modelRegistry,
    new AuthStore({ env: {}, profiles: [] }),
  );
  providerRegistry.register({
    id: "offline",
    requiresAuth: false,
    adapter: {
      protocol: "fixture",
      create: () => new OfflineProvider(),
    },
  });
  const app = await createRuntimeApp({
    config: resolveConfig([
      "--workspace",
      workspaceRoot,
      "--session-root",
      sessionRoot,
      "--model",
      "fixture-model",
      "--approval",
      "full-auto",
    ]),
    providerId: "offline",
    modelRegistry,
    providerRegistry,
    resourceOptions: { trust: "never" },
  });

  try {
    log("S14 deterministic example");
    const usage = new UsageTracker({ telemetryEnabled: true });
    usage.record({
      provider: "offline",
      model: "fixture-model",
      sessionId: "s14",
      requestId: "request-1",
      inputTokens: 4,
      outputTokens: 3,
      pricing: {
        inputPerMillion: 1,
        outputPerMillion: 2,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
      },
      contextTokens: 7,
      contextWindow: 4_096,
    });
    const usageSummary = usage.summary("s14");

    const jsonLines: string[] = [];
    const jsonWriter = new JsonEventWriter({ sink: (line) => jsonLines.push(line) });
    jsonWriter.write({ type: "status", status: "s14-json-ready" });
    jsonWriter.write({ type: "text-delta", text: "S14 JSON event" });

    const sdk = await createAgentSession({
      app,
      sessionManager: app.sessionManager,
      resourceLoader: app.resourceLoader,
      workspaceRoot,
      sessionRoot,
      sessionId: "s14-sdk",
    });
    const sdkEvents: StreamEvent[] = [];
    const unsubscribe = sdk.subscribe((event) => {
      sdkEvents.push(event);
    });
    await sdk.prompt("S14 SDK request");
    const rpc = new RpcServer({ session: sdk });
    const firstRpc = await collect(rpc.handleLine(rpcRequest(1, "S14 RPC request")));
    const secondRpc = await collect(
      rpc.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session",
        }),
      ),
    );
    unsubscribe();
    await sdk.close();

    const parallelReadResults: string[] = [];
    for await (const event of app.toolExecutor.executeBatch([
      readCall("read-a", "A", parallelReadResults),
      readCall("read-b", "B", parallelReadResults),
    ])) {
      if (event.type === "end" && event.status === "completed") {
        parallelReadResults.push(String(event.result));
      }
    }

    const server = new FakeMcpServer();
    server.registerTool({
      name: "offline_echo",
      description: "S14 offline MCP echo",
      inputSchema: { type: "object" },
      execute: async (input) => input.value ?? "empty",
    });
    const mcp = new FakeMcpAdapter({ server, namespace: "fixture" });
    await mcp.connect();
    const discovered = await mcp.discover();
    const mcpResult = await mcp.execute(discovered[0]!.name, { value: "mcp-ok" });
    await mcp.close();

    const containerCommand = renderDockerCommand(
      {
        image: "node:22",
        mount: { source: workspaceRoot, target: "/workspace", readOnly: true },
        network: "none",
        user: "1000:1000",
        timeoutMs: 5_000,
      },
      ["node", "--version"],
    );

    log(`Provider: offline/${modelRegistry.select({ provider: "offline" })?.id}`);
    log(`Credentials required: false`);
    log(`Usage: tokens=${usageSummary.totalTokens} cost=${usageSummary.cost.total}`);
    log(`JSON events: ${jsonLines.length}`);
    log(`RPC exchange: ${firstRpc.length + secondRpc.length} responses`);
    log(`SDK subscription: ${sdkEvents.map((event) => event.type).join(",")}`);
    log(`Parallel reads: ${parallelReadResults.join(",")}`);
    log(`Fake MCP: ${String(mcpResult.content)}`);
    log(`Container policy: network=${containerCommand[4]} runner=not-started`);

    return {
      provider: "offline/fixture-model",
      usageTotalTokens: usageSummary.totalTokens,
      jsonEventCount: jsonLines.length,
      rpcResponseCount: firstRpc.length + secondRpc.length,
      sdkEventCount: sdkEvents.length,
      parallelReadResults,
      mcpTool: String(mcpResult.content),
      containerNetwork: "none",
      credentialsRequired: false,
    };
  } finally {
    await app.close();
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(sessionRoot, { recursive: true, force: true });
  }
}

function rpcRequest(id: number, task: string): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "prompt",
    params: { task },
  });
}

function readCall(id: string, value: string, reads: string[]) {
  return {
    id,
    name: id,
    kind: "read" as const,
    execute: async () => {
      reads.push(`${id}:started`);
      await Promise.resolve();
      return value;
    },
  };
}

async function collect<T>(values: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const value of values) result.push(value);
  return result;
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) printUsage();
  else await runIntegrationRuntimeExample();
}
