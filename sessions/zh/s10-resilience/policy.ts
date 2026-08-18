import type { Budget, BudgetKind } from "./budget.js";
import { retry } from "./retry.js";
import type { RetryPolicy } from "./retry.js";
import type { SerialLane } from "./serial-lane.js";
import { withTimeout } from "./timeout.js";

export interface ResilienceRunOptions {
  signal?: AbortSignal;
  kind?: BudgetKind;
  amount?: number;
  lane?: SerialLane;
}

export interface ResiliencePolicyOptions {
  budget?: Budget;
  retry?: RetryPolicy;
  timeoutMs?: number;
  lane?: SerialLane;
}

export class ResiliencePolicy {
  public readonly budget?: Budget;

  public readonly lane?: SerialLane;

  private readonly retryPolicy: RetryPolicy;

  private readonly timeoutMs?: number;

  public constructor(options: ResiliencePolicyOptions = {}) {
    this.budget = options.budget;
    this.lane = options.lane;
    this.retryPolicy = options.retry ?? {};
    this.timeoutMs = options.timeoutMs;
  }

  public run<T>(
    operation: (signal: AbortSignal) => Promise<T> | T,
    options: ResilienceRunOptions | AbortSignal = {},
  ): Promise<T> {
    const runOptions = options instanceof AbortSignal ? { signal: options } : options;
    if (runOptions.kind !== undefined) {
      this.budget?.consume(runOptions.kind, runOptions.amount ?? 1);
    }

    const execute = (): Promise<T> =>
      retry(
        (signal) =>
          this.timeoutMs === undefined
            ? operation(signal)
            : withTimeout(operation, this.timeoutMs, signal),
        this.retryPolicy,
        runOptions.signal,
      );

    return (runOptions.lane ?? this.lane)?.run(execute) ?? execute();
  }
}
