import { Budget } from "./budget.js";
import type { BudgetKind, BudgetLimits } from "./budget.js";
import { OperationTimeoutError } from "./errors.js";
import { retry, type Sleep } from "../../../../sessions/zh/s10-resilience/retry.js";
import type { StreamEvent } from "../../../../src/protocol/events.js";

export interface ResiliencePolicyOptions {
  budget?: Budget;
  limits?: BudgetLimits;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  sleep?: Sleep;
}

export class ResiliencePolicy {
  public readonly budget: Budget;
  public readonly timeoutMs: number | undefined;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly sleep: Sleep | undefined;

  public constructor(options: ResiliencePolicyOptions = {}) {
    this.budget = options.budget ?? new Budget(options.limits ?? {});
    if (
      options.timeoutMs !== undefined &&
      (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1)
    ) {
      throw new RangeError("timeoutMs must be a positive integer");
    }
    this.timeoutMs = options.timeoutMs;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 0;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 1_000;
    this.sleep = options.sleep;
  }

  public consume(kind: BudgetKind, amount = 1): void {
    this.budget.consume(kind, amount);
  }

  public assertAvailable(kind: BudgetKind, amount = 1): void {
    this.budget.assertAvailable(kind, amount);
  }

  public async run<T>(
    operation: (signal: AbortSignal) => Promise<T> | T,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    if (callerSignal?.aborted) {
      throw abortReason(callerSignal);
    }
    const deadline = this.createDeadline(callerSignal);
    const operationResult = Promise.resolve().then(() => operation(deadline.signal));
    void operationResult.catch(() => undefined);
    try {
      return await Promise.race([
        operationResult,
        deadline.timeoutPromise,
        deadline.callerAbortPromise,
      ]);
    } finally {
      deadline.cleanup();
    }
  }

  public async *stream<T>(
    operation: (signal: AbortSignal) => AsyncIterable<T>,
    callerSignal?: AbortSignal,
    onRetry?: (event: StreamEvent) => void,
  ): AsyncIterable<T> {
    if (callerSignal?.aborted) {
      throw abortReason(callerSignal);
    }
    const deadline = this.createDeadline(callerSignal);
    try {
      const values = await retry(
        async (signal) => {
          const collected: T[] = [];
          let iterator: AsyncIterator<T> | undefined;
          try {
            iterator = operation(signal)[Symbol.asyncIterator]();
            while (true) {
              const result = await Promise.race([
                iterator.next(),
                deadline.timeoutPromise,
                deadline.callerAbortPromise,
              ]);
              if (result.done) return collected;
              collected.push(result.value);
            }
          } finally {
            const returnResult = iterator?.return?.();
            if (returnResult) {
              void Promise.resolve(returnResult).catch(() => undefined);
            }
          }
        },
        {
          maxAttempts: this.maxAttempts,
          baseDelayMs: this.retryBaseDelayMs,
          maxDelayMs: this.retryMaxDelayMs,
          ...(this.sleep ? { sleep: this.sleep } : {}),
          onEvent: onRetry,
        },
        deadline.signal,
      );
      yield* values;
    } finally {
      deadline.cleanup();
    }
  }

  private createDeadline(callerSignal?: AbortSignal): Deadline {
    const controller = new AbortController();
    let timeoutHandle: NodeJS.Timeout | undefined;
    let removeCallerListener = (): void => undefined;
    let rejectTimeout!: (reason: unknown) => void;
    let rejectCallerAbort!: (reason: unknown) => void;
    const timeoutPromise = new Promise<never>((_, reject) => {
      rejectTimeout = reject;
    });
    const callerAbortPromise = new Promise<never>((_, reject) => {
      rejectCallerAbort = reject;
    });
    const abortFromCaller = (): void => {
      const reason =
        callerSignal?.reason ??
        new DOMException("The operation was aborted", "AbortError");
      controller.abort(reason);
      rejectCallerAbort(reason);
    };
    if (callerSignal) {
      if (callerSignal.aborted) {
        abortFromCaller();
      } else {
        callerSignal.addEventListener("abort", abortFromCaller, { once: true });
        removeCallerListener = () =>
          callerSignal.removeEventListener("abort", abortFromCaller);
      }
    }
    if (this.timeoutMs !== undefined) {
      timeoutHandle = setTimeout(() => {
        const error = new OperationTimeoutError(this.timeoutMs!);
        controller.abort(error);
        rejectTimeout(error);
      }, this.timeoutMs);
    }
    return {
      signal: controller.signal,
      timeoutPromise,
      callerAbortPromise,
      cleanup: () => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        removeCallerListener();
      },
    };
  }
}

interface Deadline {
  signal: AbortSignal;
  timeoutPromise: Promise<never>;
  callerAbortPromise: Promise<never>;
  cleanup: () => void;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}
