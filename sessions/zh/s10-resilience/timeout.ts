export interface TimeoutOptions {
  setTimeout?: (callback: () => void, delayMs: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

export class TimeoutError extends Error {
  public constructor(public readonly timeoutMs: number) {
    super(`Operation timed out after ${timeoutMs}ms`);
    this.name = "TimeoutError";
  }
}

export function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T> | T,
  timeoutMs: number,
  signal?: AbortSignal,
  options: TimeoutOptions = {},
): Promise<T> {
  const boundedTimeoutMs = Math.max(0, Math.floor(timeoutMs));
  const setTimer =
    options.setTimeout ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const clearTimer =
    options.clearTimeout ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  const controller = new AbortController();

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timerHolder: { value?: unknown } = {};

    const cleanup = (): void => {
      if (timerHolder.value !== undefined) {
        clearTimer(timerHolder.value);
      }
      signal?.removeEventListener("abort", onCallerAbort);
    };
    const finish = (callback: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      callback();
    };
    const onCallerAbort = (): void => {
      const reason =
        signal?.reason ?? new DOMException("The operation was aborted", "AbortError");
      controller.abort(reason);
      finish(() => reject(reason));
    };
    const onTimeout = (): void => {
      const error = new TimeoutError(boundedTimeoutMs);
      controller.abort(error);
      finish(() => reject(error));
    };

    if (signal?.aborted) {
      onCallerAbort();
      return;
    }
    signal?.addEventListener("abort", onCallerAbort, { once: true });
    timerHolder.value = setTimer(onTimeout, boundedTimeoutMs);
    Promise.resolve()
      .then(() => operation(controller.signal))
      .then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error)),
      );
  });
}
