import type { ModelProvider, ModelRequest } from "../../../src/llm/provider.js";
import type { ModelStreamEvent } from "../../../src/protocol/events.js";
import type { ToolDefinition } from "../../../src/protocol/messages.js";
import {
  ExtensionHostBlockedError,
  ExtensionHostCancelledError,
  ExtensionHost as RuntimeExtensionHost,
  type ExtensionDispatchResult,
  type ExtensionFactory,
  type ExtensionHostOptions as RuntimeExtensionHostOptions,
} from "../../../src/pi-runtime/resources/extension-host.js";
import type {
  ExtensionAPI,
  ExtensionCustomEntry,
} from "../../../src/pi-runtime/resources/extension-api.js";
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
import { SessionManager, type SessionHandle } from "./session/session-manager.js";
import type { ApplicationEvent } from "./tui/events.js";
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

export interface ExtensionApplicationBridge {
  commands(): string[];
  executeCommand<T = unknown>(name: string, args?: string): Promise<T>;
  shortcuts(): string[];
  flags(): string[];
  providers(): string[];
  dispatch<Payload = unknown, Result = unknown>(
    event: Parameters<RuntimeExtensionHost["dispatch"]>[0],
    payload: Payload,
  ): Promise<ExtensionDispatchResult<Payload, Result>>;
}

export interface MyPiApp {
  readonly config: AppConfig;
  readonly agent: CodingAgent;
  readonly sessionManager: SessionManager;
  readonly extensions?: ExtensionApplicationBridge;
  run(
    task: string,
    options?: Parameters<CodingAgent["run"]>[1],
  ): ReturnType<CodingAgent["run"]>;
}

export function createApp(options: CreateAppOptions): MyPiApp {
  const baseRegistry =
    options.registry ?? createFinalToolRegistry(options.config.workspaceRoot);
  const sessionManager =
    options.sessionManager ?? new SessionManager({ root: options.config.sessionRoot });
  let runtimeHost: RuntimeExtensionHost | undefined;
  let useInitialRuntimeHost = true;
  let currentSession: Promise<SessionHandle> | undefined;
  const runtimeExtensions: ExtensionFactory[] = options.extensions
    ? [
        {
          name: "my-pi-application-bridge",
          setup: (api: ExtensionAPI) => {
            api.on("session_start", (payload) => {
              const sessionId = getSessionId(payload);
              if (sessionId) currentSession = sessionManager.startOrResume(sessionId);
            });
            api.on("session_shutdown", () => {
              currentSession = undefined;
            });
          },
        },
        ...options.extensions,
      ]
    : [];
  const runtimeExtensionHostFactory =
    options.extensions && options.extensions.length > 0
      ? () => {
          if (useInitialRuntimeHost) {
            useInitialRuntimeHost = false;
            return new LegacyRuntimeExtensionHost(runtimeHost!);
          }
          runtimeHost = new RuntimeExtensionHost({
            ...options.extensionHostOptions,
            extensions: runtimeExtensions,
            persistEntry: persistExtensionEntry,
            reservedToolNames: baseRegistry.schemas().map((tool) => tool.name),
          });
          return new LegacyRuntimeExtensionHost(runtimeHost);
        }
      : undefined;
  if (runtimeExtensionHostFactory) {
    runtimeHost = new RuntimeExtensionHost({
      ...options.extensionHostOptions,
      extensions: runtimeExtensions,
      persistEntry: persistExtensionEntry,
      reservedToolNames: baseRegistry.schemas().map((tool) => tool.name),
    });
  }
  const registry = runtimeHost
    ? new ExtensionToolRegistry(baseRegistry, () => runtimeHost)
    : baseRegistry;
  const appProvider = runtimeHost
    ? new ExtensionModelProvider(options.provider, () => runtimeHost)
    : options.provider;
  const extensionBridge = runtimeHost
    ? createExtensionBridge(() => runtimeHost)
    : undefined;
  const planner =
    options.planner ?? new Planner({ allowedTools: () => registry.schemas() });
  const agent = new CodingAgent({
    config: options.config,
    provider: appProvider,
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
    extensions: extensionBridge,
    run: (task, runOptions) => agent.run(task, runOptions),
  };

  async function persistExtensionEntry(entry: ExtensionCustomEntry): Promise<void> {
    await options.extensionHostOptions?.persistEntry?.(entry);
    const session = await currentSession;
    await session?.appendAudit(entry as unknown as ApplicationEvent);
  }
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

class LegacyRuntimeExtensionHost implements ExtensionHost {
  public constructor(private readonly runtime: RuntimeExtensionHost) {}

  public async emit(event: Parameters<ExtensionHost["emit"]>[0]): Promise<void> {
    await this.runtime.emit(event);
  }

  public close(reason: string): Promise<void> {
    return this.runtime.close(reason);
  }
}

class ExtensionModelProvider implements ModelProvider {
  public constructor(
    private readonly base: ModelProvider,
    private readonly getHost: () => RuntimeExtensionHost | undefined,
  ) {}

  public async *stream(
    request: ModelRequest,
    signal?: AbortSignal,
  ): AsyncIterable<ModelStreamEvent> {
    const host = this.getHost();
    if (!host) {
      yield* this.base.stream(request, signal);
      return;
    }
    const context = { signal };
    const beforeAgent = await host.dispatch<ModelRequest, ModelRequest>(
      "before_agent_start",
      request,
      context,
    );
    const prepared = modelRequestFromDecision(beforeAgent);
    const beforeProvider = await host.dispatch<ModelRequest, ModelRequest>(
      "before_provider_request",
      prepared,
      context,
    );
    const finalRequest = modelRequestFromDecision(beforeProvider);
    const events: ModelStreamEvent[] = [];
    for await (const event of this.base.stream(finalRequest, signal)) {
      events.push(event);
    }
    const afterProvider = await host.dispatch<
      { events: ModelStreamEvent[] },
      { events: ModelStreamEvent[] } | ModelStreamEvent[]
    >("after_provider_response", { events }, context);
    const response = modelEventsFromDecision(afterProvider);
    yield* response;
  }
}

function createExtensionBridge(
  getHost: () => RuntimeExtensionHost | undefined,
): ExtensionApplicationBridge {
  return {
    commands: () => getHost()?.commands() ?? [],
    executeCommand: (name, args) => {
      const host = getHost();
      if (!host) return Promise.reject(new Error("Extension host is unavailable"));
      return host.executeCommand(name, args);
    },
    shortcuts: () => getHost()?.shortcuts() ?? [],
    flags: () => getHost()?.flags() ?? [],
    providers: () => getHost()?.providers() ?? [],
    dispatch: <Payload, Result>(
      event: Parameters<RuntimeExtensionHost["dispatch"]>[0],
      payload: Payload,
    ) => {
      const host = getHost();
      if (!host) return Promise.resolve({ action: "continue", payload });
      return host.dispatch<Payload, Result>(event, payload);
    },
  };
}

function modelRequestFromDecision(
  decision: ExtensionDispatchResult<ModelRequest, ModelRequest>,
): ModelRequest {
  assertModelDecisionAllowed(decision);
  const value = decision.action === "replace" ? decision.result : decision.payload;
  if (!isModelRequest(value))
    throw new TypeError("Model extension returned an invalid request");
  return value;
}

function modelEventsFromDecision(
  decision: ExtensionDispatchResult<
    { events: ModelStreamEvent[] },
    { events: ModelStreamEvent[] } | ModelStreamEvent[]
  >,
): ModelStreamEvent[] {
  assertModelDecisionAllowed(decision);
  const value = decision.action === "replace" ? decision.result : decision.payload;
  const events = Array.isArray(value) ? value : value.events;
  if (!Array.isArray(events))
    throw new TypeError("Model extension returned invalid events");
  return events;
}

function assertModelDecisionAllowed<Payload, Result>(
  decision: ExtensionDispatchResult<Payload, Result>,
): asserts decision is Exclude<
  ExtensionDispatchResult<Payload, Result>,
  { action: "block" } | { action: "cancel" }
> {
  if (decision.action === "block") throw new ExtensionHostBlockedError(decision.reason);
  if (decision.action === "cancel")
    throw new ExtensionHostCancelledError(decision.reason);
}

function isModelRequest(value: unknown): value is ModelRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { messages?: unknown }).messages)
  );
}

function getSessionId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const sessionId = (payload as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" ? sessionId : undefined;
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
