import { BudgetError } from "./errors.js";

export type BudgetKind = "turn" | "request" | "tool" | "command" | "token" | "output";

export type BudgetLimits = Partial<Record<BudgetKind, number>>;

export class Budget {
  private readonly consumed = new Map<BudgetKind, number>();

  public readonly limits: Readonly<BudgetLimits>;

  public constructor(limits: BudgetLimits) {
    for (const value of Object.values(limits)) {
      if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
        throw new RangeError("Budget limits must be finite non-negative numbers");
      }
    }
    this.limits = { ...limits };
  }

  public consume(kind: BudgetKind, amount: number): void {
    assertValidAmount(amount);
    const used = this.used(kind);
    const limit = this.limits[kind] ?? Number.POSITIVE_INFINITY;
    const available = Math.max(0, limit - used);
    if (amount > available) {
      throw new BudgetError(kind, amount, available);
    }
    this.consumed.set(kind, used + amount);
  }

  public assertAvailable(kind: BudgetKind, amount = 1): void {
    assertValidAmount(amount);
    const used = this.used(kind);
    const limit = this.limits[kind] ?? Number.POSITIVE_INFINITY;
    const available = Math.max(0, limit - used);
    if (amount > available) {
      throw new BudgetError(kind, amount, available);
    }
  }

  public used(kind: BudgetKind): number {
    return this.consumed.get(kind) ?? 0;
  }

  public remaining(kind: BudgetKind): number {
    return Math.max(
      0,
      (this.limits[kind] ?? Number.POSITIVE_INFINITY) - this.used(kind),
    );
  }
}

function assertValidAmount(amount: number): void {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new RangeError("Budget amounts must be finite non-negative integers");
  }
}
