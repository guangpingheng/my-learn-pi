import type { JsonValue, ToolDefinition } from "../../../../src/protocol/messages.js";
import type { ToolExecutionContext } from "../agent/task-loop.js";
import { WorkspaceGuard } from "../workspace/workspace-guard.js";
import type { ApplicationEvent } from "../tui/events.js";

export interface FinalToolContext extends ToolExecutionContext {
  guard?: WorkspaceGuard;
  emitUiEvent?: (event: ApplicationEvent) => Promise<void>;
}

export interface FinalToolResult {
  content: string;
  isError: boolean;
  metadata?: Record<string, JsonValue>;
  path?: string;
  bytes?: number;
  truncated?: boolean;
  files?: string[];
  matches?: Array<{ path: string; line: number; text: string }>;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  durationMs?: number;
  created?: boolean;
}

export interface FinalTool<Input = unknown> {
  name: string;
  description: string;
  parameters: Record<string, JsonValue>;
  execute(input: Input, context: FinalToolContext): Promise<FinalToolResult>;
}

export type FinalToolSchema = Omit<ToolDefinition, never>;

export function audit(
  context: FinalToolContext,
  operation: string,
  metadata: Record<string, JsonValue> = {},
): Record<string, JsonValue> {
  return {
    requestId: context.requestId,
    sessionId: context.sessionId,
    operation,
    ...metadata,
  };
}

export function workspaceGuard(context: FinalToolContext): WorkspaceGuard {
  return context.guard ?? new WorkspaceGuard(context.workspaceRoot);
}

export async function authorize(
  context: FinalToolContext,
  operation: string,
): Promise<void> {
  assertNotAborted(context.signal);
  if (!context.approval) {
    throw new Error(`Approval required for ${operation}`);
  }
  await context.emitUiEvent?.({ type: "approval-request", operation });
  const approved = await context.approval.approve(operation, context);
  assertNotAborted(context.signal);
  await context.emitUiEvent?.({ type: "approval-result", operation, approved });
  if (!approved) {
    throw new Error(`Approval denied for ${operation}`);
  }
}

export function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason ?? new Error("Operation aborted");
  }
}

export function objectInput(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${name} input must be an object`);
  }
  return value as Record<string, unknown>;
}

export function requiredString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${key} must be a non-empty string`);
  }
  return value;
}

export function boundedInteger(
  input: Record<string, unknown>,
  key: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = input[key] ?? fallback;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new TypeError(`${key} must be an integer`);
  }
  return Math.min(maximum, Math.max(minimum, value));
}
