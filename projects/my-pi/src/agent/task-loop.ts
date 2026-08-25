import type { ModelProvider } from "../../../../src/llm/provider.js";
import type { StreamEvent } from "../../../../src/protocol/events.js";
import type {
  JsonValue,
  Message,
  ToolCall,
  ToolDefinition,
} from "../../../../src/protocol/messages.js";
import { BudgetExceededError } from "../resilience/errors.js";
import type { ResiliencePolicy } from "../resilience/policy.js";
import type { ApplicationEvent } from "../tui/events.js";
import type { ContextManager } from "../../../../sessions/zh/s05-context-management/context-manager.js";
import type { SnapshotStore } from "../workspace/snapshots.js";
import type {
  ToolExecutor,
  ToolCall as RuntimeToolCall,
} from "../../../../src/pi-runtime/tools/executor.js";
import type { UsageTracker } from "../../../../src/pi-runtime/providers/usage.js";
import {
  createResultSummary,
  formatResultSummary,
  type SummaryStatus,
} from "./result-summary.js";

export interface ToolExecutionContext {
  workspaceRoot: string;
  signal: AbortSignal;
  requestId: string;
  sessionId: string;
  approval?: ApprovalPolicy;
  emitUiEvent?: (event: ApplicationEvent) => Promise<void>;
  contextManager?: ContextManager;
  contextBudgetTokens?: number;
}

export interface ApprovalPolicy {
  approve(operation: string, context: ToolExecutionContext): boolean | Promise<boolean>;
}

export type ExtensionEvent =
  | { type: "session-start"; sessionId: string }
  | { type: "session-end"; sessionId: string; reason: string }
  | {
      type: "before-model";
      sessionId: string;
      turn: number;
      messageCount: number;
    }
  | {
      type: "after-model";
      sessionId: string;
      turn: number;
      outcome: "success" | "error" | "cancelled";
    }
  | { type: "before-tool"; sessionId: string; toolCallId: string; name: string }
  | {
      type: "after-tool";
      sessionId: string;
      toolCallId: string;
      name: string;
      outcome: "success" | "error" | "cancelled";
    };

export interface ExtensionHost {
  emit(event: ExtensionEvent): Promise<void>;
  close(reason: string): Promise<void>;
}

export interface ToolExecutionResult {
  content: string;
  isError: boolean;
  metadata?: Record<string, unknown>;
}

export interface ToolRegistry {
  schemas(): ToolDefinition[];
  execute(
    name: string,
    rawArguments: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult>;
}

export interface TaskLoopContext {
  provider: ModelProvider;
  registry: ToolRegistry;
  workspaceRoot: string;
  sessionId: string;
  requestId?: string;
  task: string;
  runMode: "explain" | "edit" | "implement";
  policy: ResiliencePolicy;
  signal: AbortSignal;
  approval?: ApprovalPolicy;
  persistEvent?: (event: StreamEvent) => Promise<void>;
  persistMessage?: (message: Message) => Promise<void>;
  persistCompaction?: (removedMessageIds: readonly string[]) => Promise<void>;
  emitUiEvent?: (event: ApplicationEvent) => Promise<void>;
  contextManager?: ContextManager;
  contextBudgetTokens?: number;
  extensionHost?: ExtensionHost;
  snapshotStore?: SnapshotStore;
  snapshotId?: string;
  toolExecutor?: ToolExecutor;
  usageTracker?: UsageTracker;
  providerId?: string;
  modelId?: string;
}

interface LoopState {
  turns: number;
  toolCalls: number;
  repairs: number;
  testPassed: boolean | null;
  failures: string[];
}

function assistantMessage(content: string, toolCalls: ToolCall[]): Message | undefined {
  if (!content && toolCalls.length === 0) {
    return undefined;
  }
  return {
    role: "assistant",
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

function isTestFailure(result: ToolExecutionResult): boolean {
  return (
    result.metadata?.kind === "test-failure" ||
    (typeof result.metadata?.exitCode === "number" && result.metadata.exitCode !== 0)
  );
}

function isTestSuccess(result: ToolExecutionResult): boolean {
  return result.metadata?.kind === "test-success" || result.metadata?.exitCode === 0;
}

function isTestCall(toolCall: ToolCall): boolean {
  if (/(test|check|lint|typecheck)/u.test(toolCall.name.toLowerCase())) {
    return true;
  }
  if (toolCall.name !== "run_command") {
    return false;
  }
  try {
    const input = JSON.parse(toolCall.arguments) as { command?: string | string[] };
    const command = Array.isArray(input.command)
      ? input.command.join(" ")
      : input.command;
    return typeof command === "string" && /(test|check|lint|typecheck)/iu.test(command);
  } catch {
    return false;
  }
}

function isRepairCall(toolCall: ToolCall): boolean {
  return /(write|edit|patch|apply|repair)/u.test(toolCall.name.toLowerCase());
}

function stableMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, JsonValue> | undefined {
  if (!metadata) {
    return undefined;
  }
  try {
    const seen = new WeakSet<object>();
    const encoded = JSON.stringify(metadata, (_key, value: unknown) => {
      if (typeof value === "bigint") {
        return `${value}n`;
      }
      if (typeof value === "undefined") {
        return "[undefined]";
      }
      if (typeof value === "function") {
        return `[Function ${value.name || "anonymous"}]`;
      }
      if (typeof value === "symbol") {
        return value.toString();
      }
      if (typeof value === "number" && !Number.isFinite(value)) {
        return String(value);
      }
      if (typeof value === "object" && value !== null) {
        if (seen.has(value)) {
          return "[Circular]";
        }
        seen.add(value);
      }
      return value;
    });
    if (encoded === undefined) {
      return { serializationError: "metadata is not serializable" };
    }
    return JSON.parse(encoded) as Record<string, JsonValue>;
  } catch {
    return { serializationError: "metadata serialization failed" };
  }
}

export class TaskLoop {
  public async *run(
    messages: Message[],
    context: TaskLoopContext,
  ): AsyncIterable<StreamEvent> {
    const workingMessages = [...messages];
    const state: LoopState = {
      turns: 0,
      toolCalls: 0,
      repairs: 0,
      testPassed: null,
      failures: [],
    };
    let status: SummaryStatus = "completed";
    let terminalReason = "completed";

    while (!context.signal.aborted) {
      try {
        context.policy.consume("turn");
        context.policy.consume("request");
      } catch (error) {
        if (error instanceof BudgetExceededError) {
          status = "budget-exhausted";
          terminalReason = "budget-exhausted";
          break;
        }
        throw error;
      }
      state.turns += 1;
      let assistantContent = "";
      const toolCalls: ToolCall[] = [];
      let doneReason: string | undefined;
      let requestMessages = workingMessages;
      try {
        if (context.contextManager && context.contextBudgetTokens !== undefined) {
          const prepared = await context.contextManager.prepare(
            workingMessages,
            context.contextBudgetTokens,
          );
          requestMessages = prepared.messages;
          if (prepared.compacted) {
            await context.persistCompaction?.(prepared.removedMessageIds);
            const compactedEvent: StreamEvent = {
              type: "status",
              status: `context-compacted:${prepared.removedMessageIds.length}`,
            };
            await context.persistEvent?.(compactedEvent);
            yield compactedEvent;
          }
        }
      } catch (error) {
        const event: StreamEvent = {
          type: "error",
          message: error instanceof Error ? error.message : String(error),
          retryable: false,
        };
        await context.persistEvent?.(event);
        yield event;
        status = "failed";
        terminalReason = "context-error";
        break;
      }
      const retryEvents: StreamEvent[] = [];
      await context.extensionHost?.emit({
        type: "before-model",
        sessionId: context.sessionId,
        turn: state.turns,
        messageCount: requestMessages.length,
      });
      let modelOutcome: "success" | "error" | "cancelled" = "success";
      let modelFailed = false;

      try {
        for await (const event of context.policy.stream(
          (signal) =>
            context.provider.stream(
              { messages: [...requestMessages], tools: context.registry.schemas() },
              signal,
            ),
          context.signal,
          (event) => retryEvents.push(event),
        )) {
          while (retryEvents.length > 0) {
            const retryEvent = retryEvents.shift()!;
            await context.persistEvent?.(retryEvent);
            yield retryEvent;
          }
          if (context.signal.aborted) {
            break;
          }
          await context.persistEvent?.(event);
          yield event;
          if (event.type === "text-delta") {
            assistantContent += event.text;
          } else if (event.type === "tool-call") {
            toolCalls.push({
              id: event.id,
              name: event.name,
              arguments: event.arguments,
            });
          } else if (event.type === "usage") {
            context.usageTracker?.record({
              provider: context.providerId ?? "runtime",
              model: context.modelId ?? "unknown",
              sessionId: context.sessionId,
              requestId: context.requestId ?? `${context.sessionId}:${state.turns}`,
              updateMode: "snapshot",
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
            });
            try {
              context.policy.consume("output", event.outputTokens);
            } catch {
              status = "budget-exhausted";
            }
          } else if (event.type === "done") {
            doneReason = event.reason;
          }
        }
      } catch (error) {
        modelOutcome = context.signal.aborted ? "cancelled" : "error";
        while (retryEvents.length > 0) {
          const retryEvent = retryEvents.shift()!;
          await context.persistEvent?.(retryEvent);
          yield retryEvent;
        }
        const event: StreamEvent = {
          type: "error",
          message: error instanceof Error ? error.message : String(error),
          retryable: false,
        };
        await context.persistEvent?.(event);
        yield event;
        status = "failed";
        terminalReason = "provider-error";
        modelFailed = true;
      }
      await context.extensionHost?.emit({
        type: "after-model",
        sessionId: context.sessionId,
        turn: state.turns,
        outcome: context.signal.aborted ? "cancelled" : modelOutcome,
      });
      if (modelFailed) break;

      const nextAssistant = assistantMessage(assistantContent, toolCalls);
      if (nextAssistant) {
        workingMessages.push(nextAssistant);
        await context.persistMessage?.(nextAssistant);
      }

      if (context.signal.aborted) {
        status = "failed";
        terminalReason = "aborted";
        break;
      }

      if (
        toolCalls.length === 0 &&
        (doneReason === undefined || doneReason !== "tool_calls")
      ) {
        if (state.testPassed === false || state.failures.length > 0) {
          status = "failed";
          terminalReason = "failed";
        } else {
          terminalReason =
            doneReason === "stop" ? "completed" : (doneReason ?? "stream-ended");
        }
        break;
      }

      const parallelResults =
        context.toolExecutor &&
        toolCalls.length > 1 &&
        toolCalls.every(isParallelReadCall)
          ? await runParallelReadCalls(toolCalls, context)
          : undefined;
      if (parallelResults) state.toolCalls += toolCalls.length;

      for (const toolCall of toolCalls) {
        if (context.signal.aborted) {
          status = "failed";
          terminalReason = "aborted";
          break;
        }
        if (
          (isTestCall(toolCall) || isRepairCall(toolCall)) &&
          state.testPassed === false &&
          context.policy.budget.remaining("repair") === 0
        ) {
          status = "budget-exhausted";
          terminalReason = "repair-budget-exhausted";
          break;
        }
        let toolOutcome: "success" | "error" | "cancelled" = "success";
        let result: ToolExecutionResult;
        if (parallelResults) {
          const parallel = parallelResults.get(toolCall.id);
          result = parallel?.result ?? {
            content: parallel?.error ?? "Parallel tool execution failed",
            isError: true,
            metadata: { kind: "tool-error" },
          };
          toolOutcome = parallel?.outcome ?? "error";
        } else {
          try {
            context.policy.consume("tool");
          } catch {
            status = "budget-exhausted";
            terminalReason = "tool-budget-exhausted";
            break;
          }
          state.toolCalls += 1;
          await context.extensionHost?.emit({
            type: "before-tool",
            sessionId: context.sessionId,
            toolCallId: toolCall.id,
            name: toolCall.name,
          });
          await context.emitUiEvent?.({
            type: "tool-progress",
            message: `starting ${toolCall.name}`,
          });
          try {
            result = await context.policy.run(
              (signal) =>
                context.registry.execute(toolCall.name, toolCall.arguments, {
                  workspaceRoot: context.workspaceRoot,
                  signal,
                  requestId: toolCall.id,
                  sessionId: context.sessionId,
                  approval: context.approval,
                  emitUiEvent: context.emitUiEvent,
                }),
              context.signal,
            );
          } catch (error) {
            if (context.signal.aborted) {
              toolOutcome = "cancelled";
              await context.extensionHost?.emit({
                type: "after-tool",
                sessionId: context.sessionId,
                toolCallId: toolCall.id,
                name: toolCall.name,
                outcome: toolOutcome,
              });
              status = "failed";
              terminalReason = "aborted";
              break;
            }
            result = {
              content: error instanceof Error ? error.message : String(error),
              isError: true,
              metadata: { kind: "tool-error" },
            };
            toolOutcome = "error";
          }
          if (context.signal.aborted) {
            toolOutcome = "cancelled";
            await context.extensionHost?.emit({
              type: "after-tool",
              sessionId: context.sessionId,
              toolCallId: toolCall.id,
              name: toolCall.name,
              outcome: toolOutcome,
            });
            status = "failed";
            terminalReason = "aborted";
            break;
          }
        }
        const metadata = stableMetadata(result.metadata);
        const resultEvent: StreamEvent = {
          type: "tool-result",
          id: toolCall.id,
          result: result.content,
          ...(result.isError ? { isError: true } : {}),
          ...(metadata ? { metadata } : {}),
        };
        await context.persistEvent?.(resultEvent);
        yield resultEvent;
        await context.emitUiEvent?.({
          type: "tool-progress",
          message: `finished ${toolCall.name}`,
        });
        await context.extensionHost?.emit({
          type: "after-tool",
          sessionId: context.sessionId,
          toolCallId: toolCall.id,
          name: toolCall.name,
          outcome: result.isError ? "error" : toolOutcome,
        });
        await context.emitUiEvent?.({
          type: "audit",
          operation: `tool:${toolCall.name}`,
          outcome: result.isError ? "failed" : "completed",
          requestId: toolCall.id,
          sessionId: context.sessionId,
        });
        const toolMessage: Message = {
          role: "tool",
          toolCallId: toolCall.id,
          content: result.content,
          ...(metadata ? { metadata } : {}),
        };
        workingMessages.push(toolMessage);
        await context.persistMessage?.(toolMessage);

        if (isTestFailure(result)) {
          state.testPassed = false;
          state.failures.push(result.content);
          try {
            context.policy.consume("repair");
            state.repairs += 1;
          } catch {
            status = "budget-exhausted";
            terminalReason = "repair-budget-exhausted";
            break;
          }
        } else if (isTestSuccess(result)) {
          state.testPassed = true;
          state.failures = [];
        }
      }
      if (status !== "completed") {
        break;
      }
    }

    if (context.signal.aborted) {
      status = "failed";
      terminalReason = "aborted";
    }
    if (state.failures.length > 0) {
      status = "failed";
    }
    if (context.snapshotStore && context.snapshotId) {
      const diff = await context.snapshotStore.diff(
        context.snapshotId,
        context.signal.aborted ? undefined : context.signal,
      );
      await context.emitUiEvent?.({
        type: "diff-summary",
        summary: diff.summary,
        files: diff.files,
      });
    }
    const summary = createResultSummary({
      task: context.task,
      turns: state.turns,
      toolCalls: state.toolCalls,
      repairs: state.repairs,
      testPassed: state.testPassed,
      failures: state.failures,
      status,
    });
    const summaryEvent: StreamEvent = {
      type: "text-delta",
      text: formatResultSummary(summary),
    };
    await context.persistEvent?.(summaryEvent);
    await context.emitUiEvent?.({
      type: "final-result",
      summary: summaryEvent.text,
    });
    yield summaryEvent;
    const doneEvent: StreamEvent = { type: "done", reason: terminalReason };
    await context.persistEvent?.(doneEvent);
    yield doneEvent;
  }
}

interface ParallelToolResult {
  result?: ToolExecutionResult;
  outcome: "success" | "error" | "cancelled";
  error?: string;
}

function isParallelReadCall(call: ToolCall): boolean {
  return /^(?:read|list|search|find|glob|grep|inspect|stat|git_status|workspace)/iu.test(
    call.name,
  );
}

async function runParallelReadCalls(
  calls: readonly ToolCall[],
  context: TaskLoopContext,
): Promise<Map<string, ParallelToolResult>> {
  const results = new Map<string, ParallelToolResult>();
  const runtimeCalls: RuntimeToolCall[] = calls.map((toolCall) => ({
    id: toolCall.id,
    name: toolCall.name,
    kind: "read",
    execute: async ({ signal }) => {
      context.policy.consume("tool");
      await context.extensionHost?.emit({
        type: "before-tool",
        sessionId: context.sessionId,
        toolCallId: toolCall.id,
        name: toolCall.name,
      });
      await context.emitUiEvent?.({
        type: "tool-progress",
        message: `starting ${toolCall.name}`,
      });
      return context.policy.run(
        (executionSignal) =>
          context.registry.execute(toolCall.name, toolCall.arguments, {
            workspaceRoot: context.workspaceRoot,
            signal: executionSignal,
            requestId: toolCall.id,
            sessionId: context.sessionId,
            approval: context.approval,
            emitUiEvent: context.emitUiEvent,
          }),
        signal,
      );
    },
  }));

  for await (const event of context.toolExecutor!.executeBatch(runtimeCalls, {
    signal: context.signal,
  })) {
    if (event.type !== "end" || event.id === null) continue;
    if (event.status === "completed" && isToolExecutionResult(event.result)) {
      results.set(event.id, { result: event.result, outcome: "success" });
    } else {
      results.set(event.id, {
        outcome: event.status === "cancelled" ? "cancelled" : "error",
        error: event.error instanceof Error ? event.error.message : String(event.error),
      });
    }
  }
  return results;
}

function isToolExecutionResult(value: unknown): value is ToolExecutionResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { content?: unknown }).content === "string" &&
    typeof (value as { isError?: unknown }).isError === "boolean"
  );
}
