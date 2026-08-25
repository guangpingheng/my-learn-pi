import type { ModelProvider } from "../../../../src/llm/provider.js";
import type { StreamEvent } from "../../../../src/protocol/events.js";
import type { Message } from "../../../../src/protocol/messages.js";
import type { Planner } from "./planner.js";
import {
  TaskLoop,
  type ApprovalPolicy,
  type ExtensionHost,
  type ToolRegistry,
} from "./task-loop.js";
import type { SessionHandle, SessionManager } from "../session/session-manager.js";
import { ResiliencePolicy } from "../resilience/policy.js";
import type { AppConfig } from "../config/config.js";
import type { ApplicationEvent } from "../tui/events.js";
import { ContextManager } from "../../../../sessions/zh/s05-context-management/context-manager.js";
import type { SnapshotStore } from "../workspace/snapshots.js";
import type { ToolExecutor } from "../../../../src/pi-runtime/tools/executor.js";
import type { UsageTracker } from "../../../../src/pi-runtime/providers/usage.js";

export interface RunOptions {
  sessionId?: string;
  resume?: boolean;
  signal?: AbortSignal;
}

export type EventSink = (event: StreamEvent) => Promise<void>;
export type UiEventSink = (event: ApplicationEvent) => Promise<void>;

export interface CodingAgentOptions {
  config: AppConfig;
  provider: ModelProvider;
  registry: ToolRegistry;
  planner: Planner;
  sessionManager: SessionManager;
  runtimeSessionFactory?: (id?: string) => SessionHandle;
  toolExecutor?: ToolExecutor;
  usageTracker?: UsageTracker;
  providerId?: string;
  modelId?: string;
  policyFactory?: () => ResiliencePolicy;
  approval?: ApprovalPolicy;
  extensionHostFactory?: () => ExtensionHost;
  eventSinkFactory?: () => EventSink;
  uiEventSinkFactory?: () => UiEventSink;
  snapshotStore?: SnapshotStore;
}

class NoopExtensionHost implements ExtensionHost {
  public async emit(): Promise<void> {}

  public async close(): Promise<void> {}
}

export class CodingAgent {
  private readonly loop = new TaskLoop();
  private readonly contextManager = new ContextManager();
  private requestSequence = 0;

  public constructor(private readonly options: CodingAgentOptions) {}

  public async *run(
    task: string,
    options: RunOptions = {},
  ): AsyncIterable<StreamEvent> {
    const session = this.options.runtimeSessionFactory
      ? this.options.runtimeSessionFactory(options.sessionId)
      : await this.options.sessionManager.startOrResume(options.sessionId);
    const extensionHost =
      this.options.extensionHostFactory?.() ?? new NoopExtensionHost();
    const eventSink = this.options.eventSinkFactory?.();
    const uiEventSink = this.options.uiEventSinkFactory?.();
    const snapshotId = this.options.snapshotStore
      ? await this.options.snapshotStore.capture([], options.signal)
      : undefined;
    await extensionHost.emit({ type: "session-start", sessionId: session.id });
    const recovered = options.resume ? await session.recover() : undefined;
    let messages: Message[];
    if (recovered?.messages.length) {
      messages = [...recovered.messages];
      if (task.trim()) {
        const userMessage: Message = { role: "user", content: task };
        messages.push(userMessage);
        await session.appendMessage(userMessage);
      }
    } else {
      messages = await this.options.planner.buildInitialContext(
        task,
        this.options.config.workspaceRoot,
      );
      for (const message of messages) {
        await session.appendMessage(message);
      }
    }

    const policy =
      this.options.policyFactory?.() ??
      new ResiliencePolicy({
        limits: {
          turn: this.options.config.maxTurns,
          request: this.options.config.maxTurns,
          tool: this.options.config.maxToolCalls,
          repair: this.options.config.repairBudget,
        },
        timeoutMs: this.options.config.requestTimeoutMs,
      });
    let reason = "completed";
    try {
      for await (const event of this.loop.run(messages, {
        provider: this.options.provider,
        registry: this.options.registry,
        workspaceRoot: this.options.config.workspaceRoot,
        sessionId: session.id,
        requestId: `${session.id}:${++this.requestSequence}`,
        task,
        runMode: this.options.config.runMode,
        policy,
        signal: options.signal ?? new AbortController().signal,
        approval: this.options.approval,
        persistEvent: async (event) => {
          await session.append(event);
          await eventSink?.(event);
        },
        persistMessage: (message: Message) => session.appendMessage(message),
        persistCompaction: (removedMessageIds) =>
          session.appendCompaction?.(removedMessageIds) ?? Promise.resolve(),
        emitUiEvent: async (event) => {
          await session.appendAudit(event);
          await uiEventSink?.(event);
        },
        contextManager: this.contextManager,
        contextBudgetTokens: this.options.config.contextBudgetTokens,
        extensionHost,
        toolExecutor: this.options.toolExecutor,
        usageTracker: this.options.usageTracker,
        providerId: this.options.providerId,
        modelId: this.options.modelId ?? this.options.config.model,
        snapshotStore: this.options.snapshotStore,
        snapshotId,
      })) {
        if (event.type === "done") {
          reason = event.reason;
        }
        yield event;
      }
    } finally {
      await extensionHost.emit({ type: "session-end", sessionId: session.id, reason });
      await extensionHost.close(reason);
    }
  }

  public session(session: SessionHandle): SessionHandle {
    return session;
  }
}
