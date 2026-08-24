import { ExecutionLane, type ExecutionKind } from "./execution-lanes.js";

export type ToolExecutionKind = ExecutionKind;
export type TerminationHint = "continue" | "stop";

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
      id: string;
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
      id: string;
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
  persist?: (
    call: ToolCall,
    result: unknown,
    context: ToolExecutionContext,
  ) => void | Promise<void>;
}

class BatchSkippedError extends Error {
  public constructor() {
    super("Batch terminated before tool started");
    this.name = "BatchSkippedError";
  }
}

class BatchCancelledError extends Error {
  public constructor(reason: unknown) {
    super(typeof reason === "string" ? reason : "Tool batch cancelled");
    this.name = "AbortError";
  }
}

export async function* runParallelBatch(
  calls: readonly ToolCall[],
  batchContext: ToolBatchContext = {},
  options: ParallelBatchOptions = {},
): AsyncIterable<ToolLifecycleEvent> {
  const lane =
    options.lane ?? new ExecutionLane({ readConcurrency: options.readConcurrency });
  const controller = new AbortController();
  const signal = batchContext.signal ?? controller.signal;
  const context: ToolExecutionContext = {
    signal,
    requestId: batchContext.requestId,
    workspaceRoot: batchContext.workspaceRoot,
    terminationHint: batchContext.terminationHint,
  };
  let stopped = false;
  let completed = 0;
  let done = false;
  const results: Array<{ call: ToolCall; result: unknown } | null | undefined> = [];
  let nextToPersist = 0;
  let persistenceError: unknown;
  const eventQueue: ToolLifecycleEvent[] = [];
  let wake: (() => void) | undefined;

  const push = (event: ToolLifecycleEvent): void => {
    eventQueue.push(event);
    wake?.();
    wake = undefined;
  };

  const persistReady = async (): Promise<void> => {
    while (!persistenceError && results[nextToPersist] !== undefined) {
      const ready = results[nextToPersist];
      results[nextToPersist] = undefined;
      nextToPersist += 1;
      if (ready && options.persist)
        await options.persist(ready.call, ready.result, context);
    }
  };

  const schedule = async (call: ToolCall, index: number): Promise<void> => {
    if (!isValidToolCall(call)) {
      push({
        type: "end",
        index,
        id: String(call.id),
        name: String(call.name),
        kind: call.kind,
        status: "failed",
        error: new TypeError("Invalid tool call"),
      });
      completed += 1;
      results[index] = null;
      if (completed === calls.length) {
        done = true;
        wake?.();
        wake = undefined;
      }
      return;
    }

    try {
      const result = await lane.run(call.kind, async () => {
        if (stopped) throw new BatchSkippedError();
        if (signal.aborted) throw new BatchCancelledError(signal.reason);
        push({ type: "start", index, id: call.id, name: call.name, kind: call.kind });
        if (call.update) {
          await call.update(
            (message) =>
              push({ type: "update", index, id: call.id, name: call.name, message }),
            context,
          );
        }
        return call.execute(context);
      });
      if (signal.aborted) throw new BatchCancelledError(signal.reason);
      const terminationHint = getTerminationHint(result);
      if (
        terminationHint === "stop" &&
        batchContext.terminationHint === "stop-after-result"
      ) {
        stopped = true;
      }
      results[index] = { call, result };
      push({
        type: "end",
        index,
        id: call.id,
        name: call.name,
        kind: call.kind,
        status: "completed",
        result,
        terminationHint,
      });
    } catch (error) {
      const skipped = error instanceof BatchSkippedError;
      const cancelled = signal.aborted || error instanceof BatchCancelledError;
      push({
        type: "end",
        index,
        id: call.id,
        name: call.name,
        kind: call.kind,
        status: skipped ? "skipped" : cancelled ? "cancelled" : "failed",
        error,
      });
      results[index] = null;
    } finally {
      completed += 1;
      try {
        await persistReady();
      } catch (error) {
        persistenceError = error;
      }
      if (completed === calls.length) {
        done = true;
        wake?.();
        wake = undefined;
      }
    }
  };

  for (const [index, call] of calls.entries()) void schedule(call, index);
  if (calls.length === 0) done = true;

  while (!done || eventQueue.length > 0) {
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
  if (persistenceError) throw persistenceError;
}

function isValidToolCall(call: ToolCall): boolean {
  return (
    typeof call === "object" &&
    call !== null &&
    typeof call.id === "string" &&
    typeof call.name === "string" &&
    (call.kind === "read" || call.kind === "write") &&
    typeof call.execute === "function"
  );
}

function getTerminationHint(value: unknown): TerminationHint | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const hint = (value as { terminationHint?: unknown }).terminationHint;
  return hint === "continue" || hint === "stop" ? hint : undefined;
}
