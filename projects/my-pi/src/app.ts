import type { ModelProvider, ModelRequest } from "../../../src/llm/provider.js";
import { pathToFileURL } from "node:url";
import type { ModelStreamEvent, StreamEvent } from "../../../src/protocol/events.js";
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
import { ResiliencePolicy, type ResiliencePolicyOptions } from "./resilience/policy.js";
import { OperationTimeoutError } from "./resilience/errors.js";
import type { Sleep } from "../../../sessions/zh/s10-resilience/retry.js";
import {
  classifyError,
  type AgentErrorKind,
} from "../../../sessions/zh/s10-resilience/errors.js";
import {
  ApprovalPolicy as FinalApprovalPolicy,
  type ApprovalPrompter,
} from "./approvals/approval-policy.js";
import { TerminalPrompter } from "./approvals/terminal-prompter.js";
import { createFinalToolRegistry } from "./tools/tool-registry.js";
import { SnapshotStore } from "./workspace/snapshots.js";
import {
  ContextFileLoader,
  type ContextFileLoaderOptions,
} from "../../../src/pi-runtime/context/context-files.js";
import type {
  AuthStore,
  AuthStoreOptions,
} from "../../../src/pi-runtime/providers/auth-store.js";
import {
  ModelRegistry,
  type ModelRegistry as RuntimeModelRegistry,
} from "../../../src/pi-runtime/providers/model-registry.js";
import {
  ProviderRegistry,
  type ProviderRegistry as RuntimeProviderRegistry,
} from "../../../src/pi-runtime/providers/provider-registry.js";
import {
  ResourceLoader,
  type ResourceLoaderOptions,
} from "../../../src/pi-runtime/resources/resource-loader.js";
import {
  JsonEventWriter,
  type JsonEventSink,
} from "../../../src/pi-runtime/transport/json-events.js";
import { ToolExecutor } from "../../../src/pi-runtime/tools/executor.js";
import {
  UsageTracker,
  type UsageSummary,
} from "../../../src/pi-runtime/providers/usage.js";

type ExtensionSetup = (api: ExtensionAPI) => void | Promise<void>;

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
  runtimeSessionFactory?: (id?: string) => SessionHandle;
  toolExecutor?: ToolExecutor;
  usageTracker?: UsageTracker;
  providerId?: string;
  modelId?: string;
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
  readonly runtimeExtensionHost?: RuntimeExtensionHost;
  run(
    task: string,
    options?: Parameters<CodingAgent["run"]>[1],
  ): ReturnType<CodingAgent["run"]>;
  readonly usageTracker?: UsageTracker;
  readonly runtimeSessionFactory?: (id?: string) => SessionHandle;
}

export interface CreateRuntimeAppOptions extends Omit<CreateAppOptions, "provider"> {
  provider?: ModelProvider;
  providerId?: string;
  modelRegistry?: RuntimeModelRegistry;
  providerRegistry?: RuntimeProviderRegistry;
  auth?: AuthStore | AuthStoreOptions;
  resourceLoader?: ResourceLoader;
  resourceOptions?: ResourceLoaderOptions;
  contextLoader?: ContextFileLoader;
  contextOptions?: ContextFileLoaderOptions;
  toolExecutor?: ToolExecutor;
  jsonSink?: JsonEventSink;
}

export interface RuntimeApp extends MyPiApp {
  readonly resourceLoader: ResourceLoader;
  readonly providerRegistry: RuntimeProviderRegistry;
  readonly extensionHost: RuntimeExtensionHost;
  readonly toolExecutor: ToolExecutor;
  readonly runtimeSessionManager: ReturnType<SessionManager["runtime"]>;
  readonly jsonEventWriter: JsonEventWriter;
  readonly usageTracker: UsageTracker;
  usageSummary(sessionId?: string): UsageSummary;
  close(): Promise<void>;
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
              if (sessionId)
                currentSession = options.runtimeSessionFactory
                  ? Promise.resolve(options.runtimeSessionFactory(sessionId))
                  : sessionManager.startOrResume(sessionId);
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
    runtimeSessionFactory: options.runtimeSessionFactory,
    toolExecutor: options.toolExecutor,
    usageTracker: options.usageTracker,
    providerId: options.providerId,
    modelId: options.modelId,
    approval:
      options.approval ??
      new FinalApprovalPolicy({
        mode: options.config.approvalMode,
        runMode: options.config.runMode,
        prompter: options.approvalPrompter ?? new TerminalPrompter(),
      }),
    extensionHostFactory: options.extensionHostFactory ?? runtimeExtensionHostFactory,
    policyFactory: runtimeHost
      ? () =>
          new IncrementalExtensionPolicy({
            limits: {
              turn: options.config.maxTurns,
              request: options.config.maxTurns,
              tool: options.config.maxToolCalls,
              repair: options.config.repairBudget,
            },
            timeoutMs: options.config.requestTimeoutMs,
          })
      : undefined,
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
    runtimeExtensionHost: runtimeHost,
    run: (task, runOptions) => agent.run(task, runOptions),
    usageTracker: options.usageTracker,
  };

  async function persistExtensionEntry(entry: ExtensionCustomEntry): Promise<void> {
    await options.extensionHostOptions?.persistEntry?.(entry);
    const session = await currentSession;
    await session?.appendAudit(entry as unknown as ApplicationEvent);
  }
}

export async function createRuntimeApp(
  options: CreateRuntimeAppOptions,
): Promise<RuntimeApp> {
  const resourceLoader =
    options.resourceLoader ??
    new ResourceLoader({
      cwd: options.config.workspaceRoot,
      ...options.resourceOptions,
    });
  try {
    if (resourceLoader.getIndex() === undefined) {
      await resourceLoader.discover({
        cwd: options.config.workspaceRoot,
        ...options.resourceOptions,
      });
    }

    const modelRegistry = options.modelRegistry ?? new ModelRegistry();
    const providerRegistry =
      options.providerRegistry ?? new ProviderRegistry(modelRegistry, options.auth);
    const providerId = options.providerId ?? "runtime";
    let provider = options.provider;
    if (provider !== undefined && providerRegistry.get(providerId) === undefined) {
      if (
        modelRegistry.select({ provider: providerId, id: options.config.model }) ===
        undefined
      ) {
        modelRegistry.register({
          provider: providerId,
          id: options.config.model,
          capabilities: {
            inputTypes: ["text"],
            toolCalling: true,
            thinking: false,
            contextWindow: options.config.contextBudgetTokens,
            maxTokens: options.config.contextBudgetTokens,
            pricing: {},
          },
        });
      }
      providerRegistry.register({
        id: providerId,
        requiresAuth: false,
        adapter: {
          protocol: "runtime-direct",
          create: () => provider!,
        },
      });
    }
    if (provider === undefined) {
      const resolved = await providerRegistry.resolveRequest({
        provider: providerId,
        model: options.config.model,
        request: { messages: [] },
      });
      provider = resolved.modelProvider;
    }

    const sessionManager =
      options.sessionManager ??
      new SessionManager({
        root: options.config.sessionRoot,
        cwd: options.config.workspaceRoot,
      });
    const contextLoader =
      options.contextLoader ?? new ContextFileLoader(options.contextOptions);
    const toolExecutor = options.toolExecutor ?? new ToolExecutor();
    const usageTracker = options.usageTracker ?? new UsageTracker();
    const registry =
      options.registry ?? createFinalToolRegistry(options.config.workspaceRoot);
    const planner =
      options.planner ??
      new Planner({
        allowedTools: () => registry.schemas(),
        contextFileLoader: contextLoader,
        skillSources: () => resourceLoader.getIndex()?.skills ?? [],
      });
    const discoveredExtensions = await loadResourceExtensions(
      resourceLoader.getIndex()?.extensions ?? [],
    );
    const application = createApp({
      ...options,
      config: options.config,
      provider,
      planner,
      sessionManager,
      registry,
      extensions: [...discoveredExtensions, ...(options.extensions ?? [])],
      runtimeSessionFactory: (id) => sessionManager.runtimeHandle(id ?? "runtime"),
      toolExecutor,
      usageTracker,
      providerId,
      modelId: options.config.model,
    });
    const extensionHost =
      application.runtimeExtensionHost ??
      new RuntimeExtensionHost({ ...options.extensionHostOptions });
    resourceLoader.attachExtensionHost(extensionHost, async (descriptors) =>
      loadResourceExtensions(descriptors),
    );
    const jsonEventWriter = new JsonEventWriter({ sink: options.jsonSink });

    return {
      ...application,
      resourceLoader,
      providerRegistry,
      extensionHost,
      toolExecutor,
      usageTracker,
      runtimeSessionManager: sessionManager.runtime("runtime"),
      jsonEventWriter,
      usageSummary: (sessionId) => usageTracker.summary(sessionId),
      close: async () => {
        await extensionHost.close("runtime-app-closed");
        await resourceLoader.close();
      },
    };
  } catch (error) {
    try {
      await resourceLoader.close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Runtime app setup cleanup failed",
      );
    }
    throw error;
  }
}

async function loadResourceExtensions(
  descriptors: readonly {
    name: string;
    path: string;
    trust: "trusted" | "untrusted";
  }[],
): Promise<ExtensionFactory[]> {
  const extensions: ExtensionFactory[] = [];
  for (const descriptor of descriptors) {
    if (descriptor.trust !== "trusted") continue;
    const module = (await import(pathToFileURL(descriptor.path).href)) as Record<
      string,
      unknown
    >;
    const candidate = module.default ?? module.extension ?? module;
    if (typeof candidate === "function") {
      extensions.push({ name: descriptor.name, setup: candidate as ExtensionSetup });
      continue;
    }
    if (isExtensionDefinition(candidate)) {
      extensions.push({
        name: candidate.name ?? descriptor.name,
        setup: candidate.setup,
        ...(candidate.close === undefined ? {} : { close: candidate.close }),
      });
      continue;
    }
    throw new TypeError(`Resource extension ${descriptor.path} has no setup function`);
  }
  return extensions;
}

function isExtensionDefinition(value: unknown): value is {
  name?: string;
  setup: ExtensionSetup;
  close?: () => void | Promise<void>;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { setup?: unknown }).setup === "function"
  );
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
    const decision = await this.runtime.emit(event);
    if (decision.action === "block")
      throw new ExtensionHostBlockedError(decision.reason);
    if (decision.action === "cancel")
      throw new ExtensionHostCancelledError(decision.reason);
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
    for await (const event of this.base.stream(finalRequest, signal)) {
      const afterProvider: ExtensionDispatchResult<
        { event: ModelStreamEvent },
        { event: ModelStreamEvent }
      > = await host.dispatch("after_provider_response", { event }, context);
      assertModelDecisionAllowed(afterProvider);
      const response =
        afterProvider.action === "replace"
          ? afterProvider.result.event
          : afterProvider.payload.event;
      if (!isModelStreamEvent(response)) {
        throw new TypeError("Model extension returned an invalid event");
      }
      yield response;
    }
  }
}

class IncrementalExtensionPolicy extends ResiliencePolicy {
  private readonly incrementalMaxAttempts: number;
  private readonly incrementalRetryBaseDelayMs: number;
  private readonly incrementalRetryMaxDelayMs: number;
  private readonly incrementalSleep: Sleep | undefined;

  public constructor(options: ResiliencePolicyOptions) {
    super(options);
    this.incrementalMaxAttempts = options.maxAttempts ?? 3;
    this.incrementalRetryBaseDelayMs = options.retryBaseDelayMs ?? 0;
    this.incrementalRetryMaxDelayMs = options.retryMaxDelayMs ?? 1_000;
    this.incrementalSleep = options.sleep;
  }

  public async *stream<T>(
    operation: (signal: AbortSignal) => AsyncIterable<T>,
    callerSignal?: AbortSignal,
    onRetry?: (event: StreamEvent) => void,
  ): AsyncIterable<T> {
    if (callerSignal?.aborted) throw callerSignal.reason;
    const controller = new AbortController();
    let rejectCaller!: (error: unknown) => void;
    const callerAbortPromise = new Promise<never>((_, reject) => {
      rejectCaller = reject;
    });
    const abortFromCaller = (): void => {
      const reason = callerSignal?.reason;
      controller.abort(reason);
      rejectCaller(reason);
    };
    if (callerSignal)
      callerSignal.addEventListener("abort", abortFromCaller, { once: true });
    let timeout: NodeJS.Timeout | undefined;
    let rejectTimeout!: (error: unknown) => void;
    const timeoutPromise = new Promise<never>((_, reject) => {
      rejectTimeout = reject;
    });
    if (this.timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        const error = new OperationTimeoutError(this.timeoutMs!);
        controller.abort(error);
        rejectTimeout(error);
      }, this.timeoutMs);
    }
    try {
      for (let attempt = 1; attempt <= this.incrementalMaxAttempts; attempt += 1) {
        let iterator: AsyncIterator<T> | undefined;
        let yielded = false;
        try {
          iterator = operation(controller.signal)[Symbol.asyncIterator]();
          while (true) {
            const next = iterator.next();
            void next.catch(() => undefined);
            const result = await Promise.race([
              next,
              timeoutPromise,
              callerAbortPromise,
            ]);
            if (result.done) return;
            yielded = true;
            yield result.value;
          }
        } catch (error) {
          const classified = classifyError(error);
          if (
            yielded ||
            attempt >= this.incrementalMaxAttempts ||
            controller.signal.aborted ||
            !isRetryableExtensionError(classified.kind, classified.retryable)
          ) {
            throw classified;
          }
          const delayMs = Math.min(
            this.incrementalRetryMaxDelayMs,
            this.incrementalRetryBaseDelayMs * Math.pow(2, Math.min(attempt - 1, 30)),
          );
          onRetry?.({
            type: "retry",
            attempt,
            maxAttempts: this.incrementalMaxAttempts,
            delayMs,
            errorKind: classified.kind,
            message: classified.message,
          });
          await sleepForRetry(this.incrementalSleep, delayMs, controller.signal);
        } finally {
          const returnResult = iterator?.return?.();
          if (returnResult) void Promise.resolve(returnResult).catch(() => undefined);
        }
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      callerSignal?.removeEventListener("abort", abortFromCaller);
    }
  }
}

function isRetryableExtensionError(kind: AgentErrorKind, retryable: boolean): boolean {
  return retryable && (kind === "rate-limit" || kind === "transient-network");
}

async function sleepForRetry(
  sleep: Sleep | undefined,
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw signal.reason;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = (): void => {
      signal.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
    };
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = (): void => {
      finish(() => reject(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (sleep) {
      Promise.resolve(sleep(delayMs, signal)).then(
        () => finish(resolve),
        (error: unknown) => finish(() => reject(error)),
      );
    } else if (delayMs === 0) {
      finish(resolve);
    } else {
      timer = setTimeout(() => finish(resolve), delayMs);
    }
    if (signal.aborted) onAbort();
  });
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

function isModelStreamEvent(value: unknown): value is ModelStreamEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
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
