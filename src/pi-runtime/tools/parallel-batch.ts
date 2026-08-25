import { ExecutionLane, type ExecutionKind } from "./execution-lanes.js";

export type ToolExecutionKind = ExecutionKind;
export type TerminationHint = "continue" | "stop";
export type ToolFailurePolicy = "collect" | "fail-fast";
export type ToolBatchErrorCode =
  | "invalid-call"
  | "duplicate-call-id"
  | "preflight-failed"
  | "timeout"
  | "cancelled"
  | "handler-failed";

export interface ToolExecutionContext {
  signal: AbortSignal;
  requestId?: string;
  workspaceRoot?: string;
  terminationHint?: "stop-after-result";
}

export interface ToolBatchContext extends Omit<
  Partial<ToolExecutionContext>,
  "signal"
> {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ToolCall<TResult = unknown> {
  id: string;
  name: string;
  kind: ToolExecutionKind;
  execute(context: ToolExecutionContext): TResult | Promise<TResult>;
  update?: (
    emit: (message: string) => void,
    context: ToolExecutionContext,
  ) => void | Promise<void>;
}

export type ToolLifecycleEvent<TResult = unknown> =
  | {
      type: "start";
      index: number;
      id: string | null;
      name: string;
      kind: ToolExecutionKind;
    }
  | {
      type: "update";
      index: number;
      id: string;
      name: string;
      message: string;
    }
  | {
      type: "end";
      index: number;
      id: string | null;
      name: string;
      kind: ToolExecutionKind;
      status: "completed" | "failed" | "cancelled" | "skipped";
      result?: TResult;
      error?: unknown;
      terminationHint?: TerminationHint;
    };

export interface ParallelBatchOptions {
  lane?: ExecutionLane;
  readConcurrency?: number;
  timeoutMs?: number;
  failurePolicy?: ToolFailurePolicy;
  persist?: (
    call: ToolCall,
    result: unknown,
    context: ToolExecutionContext,
  ) => void | Promise<void>;
}

export class ToolBatchError extends Error {
  public readonly code: ToolBatchErrorCode;

  public constructor(code: ToolBatchErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ToolBatchError";
    this.code = code;
  }
}

class BatchSkippedError extends Error {
  public constructor() {
    super("Batch terminated before tool started");
    this.name = "BatchSkippedError";
  }
}

export async function* runParallelBatch(
  calls: readonly ToolCall[],
  batchContext: ToolBatchContext = {},
  options: ParallelBatchOptions = {},
): AsyncIterable<ToolLifecycleEvent> {
  if (!Array.isArray(calls)) {
    throw new ToolBatchError("invalid-call", "Tool batch must be an array");
  }
  const timeoutMs = options.timeoutMs ?? batchContext.timeoutMs;
  validateTimeout(timeoutMs);
  const failurePolicy = options.failurePolicy ?? "collect";
  validateFailurePolicy(failurePolicy);
  const preflightErrors = preflight(calls);
  if (preflightErrors) {
    for (const [index, call] of calls.entries()) {
      const error =
        preflightErrors[index] ??
        new ToolBatchError("preflight-failed", "Batch preflight failed");
      yield createEndEvent(call, index, "failed", error);
    }
    return;
  }

  const lane =
    options.lane ?? new ExecutionLane({ readConcurrency: options.readConcurrency });
  const batchController = new AbortController();
  const callControllers = new Set<AbortController>();
  const scheduledTasks: Promise<void>[] = [];
  const parentSignal = batchContext.signal;
  const abortBatch = (reason: unknown): void => {
    if (!batchController.signal.aborted) batchController.abort(reason);
    for (const controller of callControllers) {
      if (!controller.signal.aborted) controller.abort(reason);
    }
  };
  const abortParent = (): void => abortBatch(parentSignal?.reason);
  if (parentSignal?.aborted) abortParent();
  else parentSignal?.addEventListener("abort", abortParent, { once: true });

  const signal = batchController.signal;
  const context: ToolExecutionContext = {
    signal,
    requestId: batchContext.requestId,
    workspaceRoot: batchContext.workspaceRoot,
    terminationHint: batchContext.terminationHint,
  };
  let stopped = false;
  let disposed = false;
  let completed = 0;
  const results: Array<{ call: ToolCall; result: unknown } | null | undefined> = [];
  const updates: string[][] = calls.map(() => []);
  const endEvents: Array<Extract<ToolLifecycleEvent, { type: "end" }> | undefined> = [];
  const eventQueue: ToolLifecycleEvent[] = [];
  let wake: (() => void) | undefined;

  const push = (event: ToolLifecycleEvent): void => {
    if (disposed) return;
    eventQueue.push(event);
    wake?.();
    wake = undefined;
  };

  const schedule = async (call: ToolCall, index: number): Promise<void> => {
    let executionActive = true;
    const callController = new AbortController();
    callControllers.add(callController);
    const abortCall = (): void => {
      if (!callController.signal.aborted) callController.abort(signal.reason);
    };
    if (signal.aborted) abortCall();
    else signal.addEventListener("abort", abortCall, { once: true });
    try {
      const result = await lane.run(call.kind, async () => {
        try {
          return await runWithDeadline(
            async (callSignal) => {
              if (stopped) throw new BatchSkippedError();
              if (callSignal.aborted || disposed) {
                throw cancellationError(callSignal.reason);
              }
              push({
                type: "start",
                index,
                id: call.id,
                name: call.name,
                kind: call.kind,
              });
              if (call.update) {
                await call.update(
                  (message) => {
                    if (executionActive) updates[index]?.push(message);
                  },
                  { ...context, signal: callSignal },
                );
              }
              return call.execute({ ...context, signal: callSignal });
            },
            callController,
            timeoutMs,
          );
        } catch (error) {
          if (failurePolicy === "fail-fast" && !(error instanceof BatchSkippedError)) {
            abortBatch(error);
          }
          throw error;
        }
      });
      if (signal.aborted) throw cancellationError(signal.reason);
      const terminationHint = getTerminationHint(result);
      if (
        terminationHint === "stop" &&
        batchContext.terminationHint === "stop-after-result"
      ) {
        stopped = true;
      }
      results[index] = { call, result };
      endEvents[index] = {
        type: "end",
        index,
        id: call.id,
        name: call.name,
        kind: call.kind,
        status: "completed",
        result,
        terminationHint,
      };
    } catch (error) {
      const skipped = error instanceof BatchSkippedError;
      const cancelled = isCancellation(error);
      results[index] = null;
      endEvents[index] = {
        type: "end",
        index,
        id: call.id,
        name: call.name,
        kind: call.kind,
        status: skipped ? "skipped" : cancelled ? "cancelled" : "failed",
        error: normalizeToolError(error),
      };
    } finally {
      callControllers.delete(callController);
      signal.removeEventListener("abort", abortCall);
      executionActive = false;
      completed += 1;
      if (completed === calls.length) {
        wake?.();
        wake = undefined;
      }
    }
  };

  try {
    for (const [index, call] of calls.entries()) {
      scheduledTasks.push(schedule(call, index));
    }

    while (completed < calls.length || eventQueue.length > 0) {
      if (eventQueue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      while (eventQueue.length > 0) {
        const event = eventQueue.shift();
        if (event) yield event;
      }
    }

    for (let index = 0; index < calls.length; index += 1) {
      const end = endEvents[index];
      if (!end) continue;
      for (const message of updates[index] ?? []) {
        push({ type: "update", index, id: end.id as string, name: end.name, message });
      }
      const ready = results[index];
      if (ready && end.status === "completed" && options.persist && !signal.aborted) {
        try {
          await options.persist(ready.call, ready.result, context);
        } catch (error) {
          end.status = "failed";
          end.error = new ToolBatchError(
            "handler-failed",
            `Persistence failed for tool "${end.name}"`,
            error,
          );
        }
      }
      push(end);
      while (eventQueue.length > 0) {
        const event = eventQueue.shift();
        if (event) yield event;
      }
    }
  } finally {
    disposed = true;
    const cleanupReason = new ToolBatchError("cancelled", "Tool batch consumer closed");
    abortBatch(cleanupReason);
    parentSignal?.removeEventListener("abort", abortParent);
    wake?.();
    wake = undefined;
    // Signal-ignorant handlers cannot be forcibly terminated; their lifecycle
    // race settles here, while the handler itself may finish later.
    await Promise.allSettled(scheduledTasks);
    callControllers.clear();
  }
}

function preflight(
  calls: readonly ToolCall[],
): Array<ToolBatchError | undefined> | undefined {
  const errors: Array<ToolBatchError | undefined> = [];
  const firstById = new Map<string, number>();
  let hasError = false;
  for (const [index, call] of calls.entries()) {
    if (!isValidToolCall(call)) {
      errors[index] = new ToolBatchError("invalid-call", "Malformed tool call");
      hasError = true;
      continue;
    }
    const first = firstById.get(call.id);
    if (first !== undefined) {
      const error = new ToolBatchError(
        "duplicate-call-id",
        `Duplicate tool call id: ${call.id}`,
      );
      errors[index] = error;
      errors[first] = error;
      hasError = true;
    } else {
      firstById.set(call.id, index);
    }
  }
  if (!hasError) return undefined;
  for (let index = 0; index < calls.length; index += 1) {
    if (!errors[index]) {
      errors[index] = new ToolBatchError("preflight-failed", "Batch preflight failed");
    }
  }
  return errors;
}

function createEndEvent(
  call: ToolCall,
  index: number,
  status: "failed" | "cancelled" | "skipped",
  error: ToolBatchError,
): Extract<ToolLifecycleEvent, { type: "end" }> {
  return {
    type: "end",
    index,
    id: getCallId(call),
    name: getCallName(call),
    kind: getCallKind(call),
    status,
    error,
  };
}

function runWithDeadline<T>(
  operation: (signal: AbortSignal) => T | Promise<T>,
  controller: AbortController,
  timeoutMs: number | undefined,
): Promise<T> {
  const signal = controller.signal;
  const operationPromise = Promise.resolve().then(() => operation(signal));
  void operationPromise.catch(() => undefined);
  if (timeoutMs === undefined) {
    return raceWithSignal(operationPromise, signal);
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      finishReject(
        new ToolBatchError("timeout", `Tool execution exceeded ${timeoutMs}ms`),
      );
      controller.abort(
        new ToolBatchError("timeout", `Tool execution exceeded ${timeoutMs}ms`),
      );
    }, timeoutMs);
    const onAbort = (): void => finishReject(cancellationError(signal.reason));
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const finishResolve = (value: T): void => {
      if (settled) return;
      settled = true;
      finish();
      resolve(value);
    };
    const finishReject = (error: unknown): void => {
      if (settled) return;
      settled = true;
      finish();
      reject(error);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    operationPromise.then(finishResolve, finishReject);
  });
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      reject(cancellationError(signal.reason));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function cancellationError(reason: unknown): ToolBatchError {
  return new ToolBatchError(
    "cancelled",
    typeof reason === "string" ? reason : "Tool batch cancelled",
  );
}

function isCancellation(error: unknown): boolean {
  return error instanceof ToolBatchError && error.code === "cancelled";
}

function normalizeToolError(error: unknown): unknown {
  if (error instanceof ToolBatchError) return error;
  return new ToolBatchError(
    "handler-failed",
    error instanceof Error ? error.message : "Tool execution failed",
    error,
  );
}

function validateTimeout(timeoutMs: number | undefined): void {
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1)) {
    throw new RangeError("timeoutMs must be a positive integer");
  }
}

function validateFailurePolicy(policy: string): void {
  if (policy !== "collect" && policy !== "fail-fast") {
    throw new RangeError(`Unknown batch failure policy: ${policy}`);
  }
}

function isValidToolCall(call: ToolCall): boolean {
  return (
    typeof call === "object" &&
    call !== null &&
    typeof call.id === "string" &&
    call.id.length > 0 &&
    typeof call.name === "string" &&
    call.name.length > 0 &&
    (call.kind === "read" || call.kind === "write") &&
    typeof call.execute === "function"
  );
}

function getCallId(call: ToolCall): string | null {
  return isRecord(call) && typeof call.id === "string" ? call.id : null;
}

function getCallName(call: ToolCall): string {
  return isRecord(call) && typeof call.name === "string" ? call.name : "<invalid>";
}

function getCallKind(call: ToolCall): ToolExecutionKind {
  return isRecord(call) && (call.kind === "read" || call.kind === "write")
    ? call.kind
    : "read";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getTerminationHint(value: unknown): TerminationHint | undefined {
  if (!isRecord(value)) return undefined;
  const hint = value.terminationHint;
  return hint === "continue" || hint === "stop" ? hint : undefined;
}
