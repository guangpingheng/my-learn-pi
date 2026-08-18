import { BudgetExceededError } from "./errors.js";

export type BudgetKind = "turn" | "request" | "tool" | "repair" | "output";
export type BudgetLimits = Partial<Record<BudgetKind, number>>;

export class Budget {
  private readonly consumed = new Map<BudgetKind, number>();

  public constructor(public readonly limits: Readonly<BudgetLimits>) {
    for (const value of Object.values(limits)) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
        throw new RangeError("Budget limits must be non-negative integers");
      }
    }
  }

  public consume(kind: BudgetKind, amount = 1): void {
    this.assertAmount(amount);
    const remaining = this.remaining(kind);
    if (amount > remaining) {
      throw new BudgetExceededError(kind, amount, remaining);
    }
    this.consumed.set(kind, this.used(kind) + amount);
  }

  public assertAvailable(kind: BudgetKind, amount = 1): void {
    this.assertAmount(amount);
    const remaining = this.remaining(kind);
    if (amount > remaining) {
      throw new BudgetExceededError(kind, amount, remaining);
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

  private assertAmount(amount: number): void {
    if (!Number.isInteger(amount) || amount < 0) {
      throw new RangeError("Budget amounts must be non-negative integers");
    }
  }
}
