export type ResilienceErrorKind = "budget" | "timeout" | "cancelled" | "unknown";

export class ResilienceError extends Error {
  public constructor(
    message: string,
    public readonly kind: ResilienceErrorKind,
    options: { cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ResilienceError";
  }
}

export class BudgetExceededError extends ResilienceError {
  public constructor(
    public readonly budgetKind: string,
    public readonly requested: number,
    public readonly remaining: number,
  ) {
    super(
      `Budget exhausted for ${budgetKind}: requested ${requested}, remaining ${remaining}`,
      "budget",
    );
    this.name = "BudgetExceededError";
  }
}

export class OperationTimeoutError extends ResilienceError {
  public constructor(public readonly timeoutMs: number) {
    super(`Operation timed out after ${timeoutMs}ms`, "timeout");
    this.name = "OperationTimeoutError";
  }
}
