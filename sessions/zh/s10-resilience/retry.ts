import type { StreamEvent } from "../../../src/protocol/events.js";
import { type AgentError, type AgentErrorKind, classifyError } from "./errors.js";

export type Sleep = (delayMs: number, signal?: AbortSignal) => Promise<void> | void;

export interface RetryPolicy {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  transientKinds?: AgentErrorKind[];
  sleep?: Sleep;
  clock?: () => number;
  onEvent?: (event: StreamEvent) => void;
}

export async function retry<T>(
  operation: (signal: AbortSignal) => Promise<T> | T,
  policy: RetryPolicy = {},
  signal?: AbortSignal,
): Promise<T> {
  const maxAttempts = boundedInteger(policy.maxAttempts ?? 1, 1, 100);
  const baseDelayMs = boundedNumber(policy.baseDelayMs ?? 100, 0, 60_000);
  const maxDelayMs = boundedNumber(policy.maxDelayMs ?? 30_000, 0, 60_000);
  const transientKinds = new Set(
    policy.transientKinds ?? ["rate-limit", "transient-network"],
  );
  const sleep = policy.sleep ?? defaultSleep;
  const startedAt = policy.clock?.();
  const operationSignal = signal ?? new AbortController().signal;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfAborted(operationSignal);
    try {
      const value = await operation(operationSignal);
      throwIfAborted(operationSignal);
      return value;
    } catch (error: unknown) {
      const classified = classifyError(error);
      const forbiddenKind =
        classified.kind === "authentication" || classified.kind === "permission";
      if (
        attempt >= maxAttempts ||
        forbiddenKind ||
        classified.retryable === false ||
        !transientKinds.has(classified.kind)
      ) {
        throw classified;
      }

      const delayMs = Math.min(
        maxDelayMs,
        baseDelayMs * Math.pow(2, Math.min(attempt - 1, 30)),
      );
      const event: StreamEvent = {
        type: "retry",
        attempt,
        maxAttempts,
        delayMs,
        errorKind: classified.kind,
        message: classified.message,
        ...(startedAt === undefined || policy.clock === undefined
          ? {}
          : { elapsedMs: Math.max(0, policy.clock() - startedAt) }),
      };
      policy.onEvent?.(event);
      await sleepWithAbort(sleep, delayMs, operationSignal);
    }
  }

  throw new Error("Retry exhausted without an operation result");
}

async function sleepWithAbort(
  sleep: Sleep,
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (!settled) {
        settled = true;
        reject(classifyError(signal.reason));
      }
    };
    const finish = (callback: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };

    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(sleep(delayMs, signal)).then(
      () => finish(resolve),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw classifyError(signal.reason);
  }
}

function defaultSleep(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timerHolder: { value?: NodeJS.Timeout } = {};
    const onAbort = (): void => {
      if (timerHolder.value !== undefined) {
        clearTimeout(timerHolder.value);
      }
      finish(() => reject(classifyError(signal?.reason)));
    };
    const cleanup = (): void => signal?.removeEventListener("abort", onAbort);
    function finish(callback: () => void = resolve): void {
      cleanup();
      callback();
    }

    timerHolder.value = setTimeout(finish, delayMs);

    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function boundedInteger(value: number, minimum: number, maximum: number): number {
  return Math.min(
    maximum,
    Math.max(minimum, Math.floor(Number.isFinite(value) ? value : minimum)),
  );
}

function boundedNumber(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : minimum));
}

export type ClassifiedRetryError = AgentError;
