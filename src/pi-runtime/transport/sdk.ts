import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import type { ModelProvider } from "../../llm/provider.js";
import type { StreamEvent } from "../../protocol/events.js";
import type { Message } from "../../protocol/messages.js";
import type { AppConfig } from "../../../projects/my-pi/src/config/config.js";
import { resolveConfig } from "../../../projects/my-pi/src/config/config.js";
import {
  createApp,
  type CreateAppOptions,
  type MyPiApp,
} from "../../../projects/my-pi/src/app.js";
import {
  SessionManager,
  type SessionHandle,
  type SessionState,
} from "../../../projects/my-pi/src/session/session-manager.js";
import type { ApplicationEvent } from "../../../projects/my-pi/src/tui/events.js";
import type { ModelDefinition, ModelRegistry } from "../providers/model-registry.js";
import {
  ResourceLoader,
  type ResourceIndex,
  type ResourceLoaderOptions,
} from "../resources/resource-loader.js";
import type { AppSettings } from "../resources/settings.js";
import type { UsageSummary } from "../providers/usage.js";

export type AgentSessionListener = (event: StreamEvent) => void | Promise<void>;

export interface AgentSessionState {
  status: "idle" | "running" | "closed";
  sessionId: string;
  events: StreamEvent[];
  steering: string[];
  followUp: string[];
  settings: AppSettings;
  resources: Partial<ResourceIndex> | Record<string, unknown>;
  model: { provider?: string; id: string };
  models: ModelDefinition[];
  error?: string;
  usage?: UsageSummary;
}

export interface AgentSession {
  prompt(task: string): Promise<StreamEvent[]>;
  abort(): Promise<void>;
  steer(message: string): number;
  followUp(message: string): number;
  subscribe(listener: AgentSessionListener): () => void;
  getState(): AgentSessionState;
  close(): Promise<void>;
}

export interface CreateAgentSessionOptions {
  provider?: ModelProvider;
  providerId?: string;
  app?: MyPiApp;
  appOptions?: Omit<CreateAppOptions, "config" | "provider" | "sessionManager">;
  config?: Partial<AppConfig>;
  workspaceRoot?: string;
  sessionRoot?: string;
  sessionId?: string;
  sessionManager?: SessionManager;
  resourceLoader?: ResourceLoader;
  resourceOptions?: ResourceLoaderOptions;
  modelRegistry?: ModelRegistry;
  eventSink?: AgentSessionListener;
  inMemory?: boolean;
}

export async function createAgentSession(
  options: CreateAgentSessionOptions,
): Promise<AgentSession> {
  const workspaceRoot = resolve(
    options.workspaceRoot ?? options.config?.workspaceRoot ?? process.cwd(),
  );
  const sessionRoot = resolve(
    options.sessionRoot ??
      options.config?.sessionRoot ??
      `${workspaceRoot}/.my-pi/sessions`,
  );

  let config: AppConfig;
  try {
    config = resolveConfig(
      [],
      {},
      {
        workspaceRoot,
        sessionRoot,
        approvalMode: "full-auto",
        outputMode: "json",
        ...options.config,
      },
    );
  } catch (error) {
    await disposeOnCreateFailure(undefined);
    throw error;
  }
  const resources =
    options.resourceLoader ?? new ResourceLoader({ cwd: workspaceRoot });
  try {
    if (
      resources.getIndex() === undefined &&
      (!options.inMemory || options.resourceLoader)
    ) {
      await resources.discover({ cwd: workspaceRoot, ...options.resourceOptions });
    }
  } catch (error) {
    await disposeOnCreateFailure(resources);
    throw error;
  }
  const sessionManager =
    options.sessionManager ??
    (options.inMemory
      ? new InMemorySessionManager()
      : new SessionManager({ root: sessionRoot }));
  const sessionId = options.sessionId ?? `sdk-${randomUUID()}`;
  const sessionHandle = options.app?.runtimeSessionFactory
    ? options.app.runtimeSessionFactory(sessionId)
    : await sessionManager.startOrResume(sessionId);
  const recovered = await sessionHandle.recover();
  if (!options.app && !options.provider) {
    await disposeOnCreateFailure(resources);
    throw new TypeError("createAgentSession requires a provider or app");
  }
  let application: MyPiApp;
  try {
    application =
      options.app ??
      createApp({
        ...options.appOptions,
        config,
        provider: options.provider!,
        sessionManager,
      });
  } catch (error) {
    await disposeOnCreateFailure(resources);
    throw error;
  }
  const index = resources.getIndex();
  const models = options.modelRegistry?.list() ?? [];
  const state: AgentSessionState = {
    status: "idle",
    sessionId,
    events: recovered.events,
    steering: [],
    followUp: [],
    settings: index?.settings ?? {},
    resources: index ?? {},
    model: { provider: options.providerId, id: config.model },
    models,
    ...(application.usageTracker === undefined
      ? {}
      : { usage: application.usageTracker.summary(sessionId) }),
  };
  const listeners = new Set<AgentSessionListener>();
  let active: Promise<void> | undefined;
  let activeController: AbortController | undefined;
  let prompted = recovered.messages.length > 0;
  let queueGeneration = 0;
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const session: AgentSession = {
    prompt(task) {
      if (closed) return Promise.reject(new Error("Agent session is closed"));
      if (active) return Promise.reject(new Error("A prompt is already running"));
      const events: StreamEvent[] = [];
      const operation = runQueued(task, events, queueGeneration);
      active = operation;
      void operation.then(
        () => {
          if (active === operation) active = undefined;
        },
        () => {
          if (active === operation) active = undefined;
        },
      );
      return operation.then(() => events);
    },
    async abort() {
      queueGeneration += 1;
      state.steering.length = 0;
      state.followUp.length = 0;
      activeController?.abort(new Error("Agent session aborted"));
      await active?.catch(() => undefined);
    },
    steer(message) {
      assertMessage(message);
      state.steering.push(message);
      return state.steering.length;
    },
    followUp(message) {
      assertMessage(message);
      state.followUp.push(message);
      return state.followUp.length;
    },
    subscribe(listener) {
      if (closed) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState() {
      return structuredClone(state);
    },
    close() {
      if (closePromise) return closePromise;
      closed = true;
      state.status = "closed";
      activeController?.abort(new Error("Agent session closed"));
      closePromise = Promise.resolve(active)
        .catch(() => undefined)
        .then(async () => {
          listeners.clear();
          await closeOwnedResources(resources);
        });
      return closePromise;
    },
  };

  return session;

  async function runQueued(
    task: string,
    output: StreamEvent[],
    generation: number,
  ): Promise<void> {
    let next = task;
    while (true) {
      await runOne(next, output);
      if (generation !== queueGeneration) return;
      const queued = state.steering.shift() ?? state.followUp.shift();
      if (queued === undefined) return;
      next = queued;
    }
  }

  async function runOne(task: string, output: StreamEvent[]): Promise<void> {
    assertMessage(task);
    state.status = "running";
    state.error = undefined;
    const controller = new AbortController();
    activeController = controller;
    try {
      for await (const event of application.run(task, {
        sessionId,
        resume: prompted,
        signal: controller.signal,
      })) {
        if (closed) return;
        prompted = true;
        output.push(event);
        state.events.push(event);
        if (application.usageTracker) {
          state.usage = application.usageTracker.summary(sessionId);
        }
        for (const listener of [...listeners]) await listener(event);
        await options.eventSink?.(event);
      }
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      if (!controller.signal.aborted) throw error;
    } finally {
      if (activeController === controller) activeController = undefined;
      if (!closed) state.status = "idle";
    }
  }
}

function assertMessage(message: string): void {
  if (typeof message !== "string" || !message.trim())
    throw new TypeError("Prompt message must be a non-empty string");
}

async function closeOwnedResources(resources: ResourceLoader): Promise<void> {
  await resources.close();
}

async function disposeOnCreateFailure(
  resources: ResourceLoader | undefined,
): Promise<void> {
  if (resources) await resources.close();
}

export type { SessionHandle };

class InMemorySessionManager extends SessionManager {
  private readonly sessions = new Map<string, MemorySessionHandle>();

  public constructor() {
    super({ root: process.cwd() });
  }

  public override async startOrResume(id?: string): Promise<SessionHandle> {
    const sessionId = id ?? `session-${randomUUID()}`;
    let session = this.sessions.get(sessionId);
    if (!session) {
      session = new MemorySessionHandle(sessionId);
      this.sessions.set(sessionId, session);
    }
    return session;
  }
}

class MemorySessionHandle implements SessionHandle {
  private readonly streamEvents: StreamEvent[] = [];
  private readonly messages: Message[] = [];
  private readonly auditEvents: ApplicationEvent[] = [];

  public constructor(public readonly id: string) {}

  public async append(event: StreamEvent): Promise<void> {
    this.streamEvents.push(structuredClone(event));
  }

  public async appendMessage(message: Message): Promise<void> {
    this.messages.push(structuredClone(message));
  }

  public async appendAudit(event: ApplicationEvent): Promise<void> {
    this.auditEvents.push(structuredClone(event));
  }

  public async events(): Promise<StreamEvent[]> {
    return structuredClone(this.streamEvents);
  }

  public async recover(): Promise<SessionState> {
    return {
      id: this.id,
      events: structuredClone(this.streamEvents),
      messages: structuredClone(this.messages),
      auditEvents: structuredClone(this.auditEvents),
    };
  }
}
