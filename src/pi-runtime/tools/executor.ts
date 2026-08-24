import {
  runParallelBatch,
  type ParallelBatchOptions,
  type ToolBatchContext,
  type ToolCall,
  type ToolLifecycleEvent,
} from "./parallel-batch.js";
import { ExecutionLane } from "./execution-lanes.js";

export type {
  ToolBatchContext,
  ToolCall,
  ToolLifecycleEvent,
} from "./parallel-batch.js";

export interface ToolExecutorOptions extends Omit<ParallelBatchOptions, "lane"> {
  lane?: ParallelBatchOptions["lane"];
}

/** Public tool execution boundary; MCP and containers are adapters outside this class. */
export class ToolExecutor {
  private readonly options: ParallelBatchOptions;

  public constructor(options: ToolExecutorOptions = {}) {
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
