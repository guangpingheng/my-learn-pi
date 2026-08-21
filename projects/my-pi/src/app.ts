import type { ModelProvider } from "../../../src/llm/provider.js";
import type { ToolDefinition } from "../../../src/protocol/messages.js";
import {
  ExtensionHost as RuntimeExtensionHost,
  type ExtensionFactory,
  type ExtensionHostOptions as RuntimeExtensionHostOptions,
} from "../../../src/pi-runtime/resources/extension-host.js";
import { CodingAgent, type EventSink, type UiEventSink } from "./agent/coding-agent.js";
import { Planner } from "./agent/planner.js";
import type {
  ApprovalPolicy,
  ExtensionHost,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolRegistry,
} from "./agent/task-loop.js";
import { resolveConfig, type AppConfig, type ProjectConfig } from "./config/config.js";
import { SessionManager } from "./session/session-manager.js";
import {
  ApprovalPolicy as FinalApprovalPolicy,
  type ApprovalPrompter,
} from "./approvals/approval-policy.js";
import { TerminalPrompter } from "./approvals/terminal-prompter.js";
import { createFinalToolRegistry } from "./tools/tool-registry.js";
import { SnapshotStore } from "./workspace/snapshots.js";

export interface CreateAppOptions {
  config: AppConfig;
  provider: ModelProvider;
  registry?: ToolRegistry;
  sessionManager?: SessionManager;
  planner?: Planner;
  approval?: ApprovalPolicy;
  approvalPrompter?: ApprovalPrompter;
  extensionHostFactory?: () => ExtensionHost;
  eventSinkFactory?: () => EventSink;
  uiEventSinkFactory?: () => UiEventSink;
  snapshotStore?: SnapshotStore;
  extensions?: readonly ExtensionFactory[];
  extensionHostOptions?: Omit<RuntimeExtensionHostOptions, "extensions">;
}

export interface MyPiApp {
  readonly config: AppConfig;
  readonly agent: CodingAgent;
  readonly sessionManager: SessionManager;
  run(
    task: string,
    options?: Parameters<CodingAgent["run"]>[1],
  ): ReturnType<CodingAgent["run"]>;
}

export function createApp(options: CreateAppOptions): MyPiApp {
  const baseRegistry =
    options.registry ?? createFinalToolRegistry(options.config.workspaceRoot);
  let runtimeHost: RuntimeExtensionHost | undefined;
  let useInitialRuntimeHost = true;
  const runtimeExtensionHostFactory =
    options.extensions && options.extensions.length > 0
      ? () => {
          if (useInitialRuntimeHost) {
            useInitialRuntimeHost = false;
            return runtimeHost!;
          }
          runtimeHost = new RuntimeExtensionHost({
            ...options.extensionHostOptions,
            extensions: options.extensions,
          });
          return runtimeHost;
        }
      : undefined;
  if (runtimeExtensionHostFactory) {
    runtimeHost = new RuntimeExtensionHost({
      ...options.extensionHostOptions,
      extensions: options.extensions,
    });
  }
  const registry = runtimeHost
    ? new ExtensionToolRegistry(baseRegistry, () => runtimeHost)
    : baseRegistry;
  const sessionManager =
    options.sessionManager ?? new SessionManager({ root: options.config.sessionRoot });
  const planner =
    options.planner ?? new Planner({ allowedTools: () => registry.schemas() });
  const agent = new CodingAgent({
    config: options.config,
    provider: options.provider,
    registry,
    planner,
    sessionManager,
    approval:
      options.approval ??
      new FinalApprovalPolicy({
        mode: options.config.approvalMode,
        runMode: options.config.runMode,
        prompter: options.approvalPrompter ?? new TerminalPrompter(),
      }),
    extensionHostFactory: options.extensionHostFactory ?? runtimeExtensionHostFactory,
    eventSinkFactory: options.eventSinkFactory,
    uiEventSinkFactory: options.uiEventSinkFactory,
    snapshotStore:
      options.snapshotStore ??
      new SnapshotStore({ root: options.config.workspaceRoot }),
  });
  return {
    config: options.config,
    agent,
    sessionManager,
    run: (task, runOptions) => agent.run(task, runOptions),
  };
}

class ExtensionToolRegistry implements ToolRegistry {
  public constructor(
    private readonly base: ToolRegistry,
    private readonly getHost: () => RuntimeExtensionHost | undefined,
  ) {}

  public schemas(): ToolDefinition[] {
    const host = this.getHost();
    return [...this.base.schemas(), ...(host?.tools() ?? [])];
  }

  public async execute(
    name: string,
    rawArguments: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const host = this.getHost();
    if (!host?.tools().some((tool) => tool.name === name)) {
      return this.base.execute(name, rawArguments, context);
    }
    let input: unknown;
    try {
      input = JSON.parse(rawArguments) as unknown;
    } catch (error) {
      throw new TypeError(`Malformed arguments for ${name}`, { cause: error });
    }
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new TypeError(`Arguments for ${name} must be an object`);
    }
    const result = await host.executeTool(name, input as Record<string, unknown>, {
      signal: context.signal,
      workspaceRoot: context.workspaceRoot,
      requestId: context.requestId,
      sessionId: context.sessionId,
    });
    if (isToolResult(result)) return result;
    return {
      content: typeof result === "string" ? result : (JSON.stringify(result) ?? ""),
      isError: false,
    };
  }
}

function isToolResult(value: unknown): value is ToolExecutionResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { content?: unknown }).content === "string" &&
    typeof (value as { isError?: unknown }).isError === "boolean"
  );
}

export function createConfiguredApp(
  provider: ModelProvider,
  argv: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  projectConfig: ProjectConfig = {},
  registry?: ToolRegistry,
): MyPiApp {
  return createApp({
    config: resolveConfig(argv, env, projectConfig),
    provider,
    registry,
  });
}
