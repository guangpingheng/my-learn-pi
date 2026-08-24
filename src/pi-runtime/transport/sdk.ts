import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { ModelProvider } from "../../llm/provider.js";
import type { StreamEvent } from "../../protocol/events.js";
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
} from "../../../projects/my-pi/src/session/session-manager.js";
import type { ModelDefinition, ModelRegistry } from "../providers/model-registry.js";
import {
  ResourceLoader,
  type ResourceIndex,
  type ResourceLoaderOptions,
} from "../resources/resource-loader.js";
import type { AppSettings } from "../resources/settings.js";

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
  let ownedSessionRoot: string | undefined;
  const sessionRoot = options.inMemory
    ? await mkdtemp(`${tmpdir()}/pi-sdk-`)
    : resolve(
        options.sessionRoot ??
          options.config?.sessionRoot ??
          `${workspaceRoot}/.my-pi/sessions`,
      );
  if (options.inMemory) ownedSessionRoot = sessionRoot;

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
    await disposeOnCreateFailure(undefined, ownedSessionRoot);
    throw error;
  }
  const resources =
    options.resourceLoader ?? new ResourceLoader({ cwd: workspaceRoot });
  try {
    if (resources.getIndex() === undefined) {
      await resources.discover({ cwd: workspaceRoot, ...options.resourceOptions });
    }
  } catch (error) {
    await disposeOnCreateFailure(resources, ownedSessionRoot);
    throw error;
  }
  const sessionManager =
    options.sessionManager ?? new SessionManager({ root: sessionRoot });
  if (!options.app && !options.provider) {
    await disposeOnCreateFailure(resources, ownedSessionRoot);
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
    await disposeOnCreateFailure(resources, ownedSessionRoot);
    throw error;
  }
  const sessionId = options.sessionId ?? `sdk-${randomUUID()}`;
  const index = resources.getIndex();
  const models = options.modelRegistry?.list() ?? [];
  const state: AgentSessionState = {
    status: "idle",
    sessionId,
    events: [],
    steering: [],
    followUp: [],
    settings: index?.settings ?? {},
    resources: index ?? {},
    model: { provider: options.providerId, id: config.model },
    models,
  };
  const listeners = new Set<AgentSessionListener>();
  let active: Promise<void> | undefined;
  let activeController: AbortController | undefined;
  let prompted = false;
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const session: AgentSession = {
    prompt(task) {
      if (closed) return Promise.reject(new Error("Agent session is closed"));
      if (active) return Promise.reject(new Error("A prompt is already running"));
      const events: StreamEvent[] = [];
      const operation = runQueued(task, events);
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
          await closeOwnedResources(resources, ownedSessionRoot);
        });
      return closePromise;
    },
  };

  return session;

  async function runQueued(task: string, output: StreamEvent[]): Promise<void> {
    let next = task;
    while (true) {
      await runOne(next, output);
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
        for (const listener of [...listeners]) await listener(event);
        await options.eventSink?.(event);
      }
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      throw error;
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

async function closeOwnedResources(
  resources: ResourceLoader,
  sessionRoot: string | undefined,
): Promise<void> {
  await resources.close();
  if (sessionRoot !== undefined)
    await rm(sessionRoot, { recursive: true, force: true });
}

async function disposeOnCreateFailure(
  resources: ResourceLoader | undefined,
  sessionRoot: string | undefined,
): Promise<void> {
  try {
    if (resources) await resources.close();
  } finally {
    if (sessionRoot !== undefined)
      await rm(sessionRoot, { recursive: true, force: true });
  }
}

export type { SessionHandle };
