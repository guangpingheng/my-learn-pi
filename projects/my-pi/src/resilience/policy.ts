import { Budget } from "./budget.js";
import type { BudgetKind, BudgetLimits } from "./budget.js";

export interface ResiliencePolicyOptions {
  budget?: Budget;
  limits?: BudgetLimits;
  timeoutMs?: number;
}

export class ResiliencePolicy {
  public readonly budget: Budget;
  public readonly timeoutMs: number | undefined;

  public constructor(options: ResiliencePolicyOptions = {}) {
    this.budget = options.budget ?? new Budget(options.limits ?? {});
    if (
      options.timeoutMs !== undefined &&
      (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1)
    ) {
      throw new RangeError("timeoutMs must be a positive integer");
    }
    this.timeoutMs = options.timeoutMs;
  }

  public consume(kind: BudgetKind, amount = 1): void {
    this.budget.consume(kind, amount);
  }

  public assertAvailable(kind: BudgetKind, amount = 1): void {
    this.budget.assertAvailable(kind, amount);
  }
}
