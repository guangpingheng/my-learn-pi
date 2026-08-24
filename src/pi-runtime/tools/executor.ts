import {
  runParallelBatch,
  type ParallelBatchOptions,
  type ToolBatchContext,
  type ToolCall,
  type ToolLifecycleEvent,
} from "./parallel-batch.js";
import { ExecutionLane } from "./execution-lanes.js";

export type {
  ToolFailurePolicy,
  ToolBatchContext,
  ToolCall,
  ToolLifecycleEvent,
} from "./parallel-batch.js";
export { ToolBatchError } from "./parallel-batch.js";

export interface ToolExecutorOptions extends Omit<ParallelBatchOptions, "lane"> {
  lane?: ParallelBatchOptions["lane"];
}

/** Public tool execution boundary; MCP and containers are adapters outside this class. */
export class ToolExecutor {
  private readonly options: ParallelBatchOptions;

  public constructor(options: ToolExecutorOptions = {}) {
    if (
      options.failurePolicy !== undefined &&
      options.failurePolicy !== "collect" &&
      options.failurePolicy !== "fail-fast"
    ) {
      throw new RangeError(
        `Unknown batch failure policy: ${String(options.failurePolicy)}`,
      );
    }
    if (
      options.timeoutMs !== undefined &&
      (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1)
    ) {
      throw new RangeError("timeoutMs must be a positive integer");
    }
    this.options = {
      ...options,
      lane:
        options.lane ?? new ExecutionLane({ readConcurrency: options.readConcurrency }),
    };
  }

  public executeBatch(
    calls: readonly ToolCall[],
    context: ToolBatchContext = {},
  ): AsyncIterable<ToolLifecycleEvent> {
    return runParallelBatch(calls, context, this.options);
  }
}
