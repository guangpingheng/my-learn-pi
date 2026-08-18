import { describe, expect, it, vi } from "vitest";

import type { StreamEvent } from "../src/protocol/events.js";
import {
  AgentError,
  BudgetError,
  classifyError,
} from "../sessions/zh/s10-resilience/errors.js";
import { Budget } from "../sessions/zh/s10-resilience/budget.js";
import { ResiliencePolicy } from "../sessions/zh/s10-resilience/policy.js";
import { retry } from "../sessions/zh/s10-resilience/retry.js";
import { SerialLane } from "../sessions/zh/s10-resilience/serial-lane.js";
import { TimeoutError, withTimeout } from "../sessions/zh/s10-resilience/timeout.js";

describe("S10 resilience error classification", () => {
  it("classifies HTTP authentication failures and preserves cause metadata", () => {
    const cause = Object.assign(new Error("bad token"), {
      status: 401,
      metadata: { requestId: "req-1" },
    });

    const error = classifyError(cause);

    expect(error).toMatchObject({
      kind: "authentication",
      retryable: false,
      cause,
      metadata: { requestId: "req-1", status: 401 },
    });
  });

  it("classifies aborts explicitly and treats unknown errors as terminal", () => {
    const abort = new DOMException("stopped", "AbortError");

    expect(classifyError(abort)).toMatchObject({
      kind: "cancelled",
      retryable: false,
    });
    const unknown = classifyError(new Error("unmapped"));
    expect(unknown).toMatchObject({
      kind: "unknown",
      retryable: false,
    });
    expect(unknown.metadata).toBeUndefined();
  });
});

describe("S10 retry", () => {
  it("does not retry authentication errors", async () => {
    let attempts = 0;
    const sleep = vi.fn(async () => undefined);

    await expect(
      retry(
        async () => {
          attempts += 1;
          throw Object.assign(new Error("unauthorized"), { status: 401 });
        },
        { maxAttempts: 4, sleep },
      ),
    ).rejects.toMatchObject({ kind: "authentication" });

    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("does not retry a timeout-looking HTTP 425 error", async () => {
    let attempts = 0;
    const sleep = vi.fn(async () => undefined);
    const error = Object.assign(new Error("request ETIMEDOUT"), {
      code: "ETIMEDOUT",
      status: 425,
    });

    await expect(
      retry(
        async () => {
          attempts += 1;
          throw error;
        },
        {
          maxAttempts: 4,
          transientKinds: ["unknown", "transient-network"],
          sleep,
        },
      ),
    ).rejects.toMatchObject({ kind: "unknown", cause: error });

    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ["authentication", "authentication"],
    ["permission", "permission"],
    ["a non-retryable transient error", "transient-network"],
  ] as const)(
    "fails closed for %s even when configured as transient",
    async (_description, kind) => {
      let attempts = 0;
      const sleep = vi.fn(async () => undefined);
      const error = new AgentError("terminal", kind, { retryable: false });

      await expect(
        retry(
          async () => {
            attempts += 1;
            throw error;
          },
          { maxAttempts: 4, transientKinds: [kind], sleep },
        ),
      ).rejects.toBe(error);

      expect(attempts).toBe(1);
      expect(sleep).not.toHaveBeenCalled();
    },
  );

  it("uses bounded exponential backoff and emits retry metadata", async () => {
    let attempts = 0;
    const delays: number[] = [];
    const events: StreamEvent[] = [];

    await expect(
      retry(
        async () => {
          attempts += 1;
          throw Object.assign(new Error("busy"), { status: 429 });
        },
        {
          maxAttempts: 4,
          baseDelayMs: 10,
          maxDelayMs: 25,
          sleep: async (delayMs) => {
            delays.push(delayMs);
          },
          onEvent: (event) => events.push(event),
        },
      ),
    ).rejects.toMatchObject({ kind: "rate-limit" });

    expect(attempts).toBe(4);
    expect(delays).toEqual([10, 20, 25]);
    expect(events).toEqual([
      {
        type: "retry",
        attempt: 1,
        maxAttempts: 4,
        delayMs: 10,
        errorKind: "rate-limit",
        message: "busy",
      },
      {
        type: "retry",
        attempt: 2,
        maxAttempts: 4,
        delayMs: 20,
        errorKind: "rate-limit",
        message: "busy",
      },
      {
        type: "retry",
        attempt: 3,
        maxAttempts: 4,
        delayMs: 25,
        errorKind: "rate-limit",
        message: "busy",
      },
    ]);
  });

  it("stops immediately when the caller aborts during backoff", async () => {
    const controller = new AbortController();
    let attempts = 0;
    let releaseSleep!: () => void;
    const sleeping = new Promise<void>((resolve) => {
      releaseSleep = resolve;
    });

    const result = retry(
      async () => {
        attempts += 1;
        throw Object.assign(new Error("temporary"), { status: 503 });
      },
      { maxAttempts: 3, sleep: async () => sleeping },
      controller.signal,
    );

    await Promise.resolve();
    controller.abort();
    await expect(result).rejects.toMatchObject({ kind: "cancelled" });
    releaseSleep();
    expect(attempts).toBe(1);
  });

  it("does not return a result after the caller aborts during an operation", async () => {
    const controller = new AbortController();
    let resolveOperation!: (value: string) => void;
    const operation = retry(
      () =>
        new Promise<string>((resolve) => {
          resolveOperation = resolve;
        }),
      {},
      controller.signal,
    );

    await Promise.resolve();
    controller.abort();
    resolveOperation("late result");

    await expect(operation).rejects.toMatchObject({ kind: "cancelled" });
  });
});

describe("S10 timeout and budgets", () => {
  it("classifies permission and non-rate-limit HTTP statuses correctly", () => {
    expect(
      classifyError(Object.assign(new Error("forbidden"), { status: 403 })).kind,
    ).toBe("permission");
    expect(
      classifyError(Object.assign(new Error("request timeout"), { status: 408 })).kind,
    ).toBe("transient-network");
    expect(
      classifyError(Object.assign(new Error("too early"), { status: 425 })).kind,
    ).toBe("unknown");
    expect(
      classifyError(
        Object.assign(new Error("request ETIMEDOUT"), {
          code: "ETIMEDOUT",
          status: 425,
        }),
      ).kind,
    ).toBe("unknown");
    expect(
      classifyError(Object.assign(new Error("too many"), { status: 429 })).kind,
    ).toBe("rate-limit");
  });

  it("classifies a timeout and aborts the operation signal", async () => {
    let scheduled: (() => void) | undefined;
    let receivedSignal: AbortSignal | undefined;
    const operation = withTimeout(
      (signal) => {
        receivedSignal = signal;
        return new Promise<never>(() => undefined);
      },
      25,
      undefined,
      {
        setTimeout: (callback) => {
          scheduled = callback;
          return 1;
        },
        clearTimeout: () => undefined,
      },
    );

    await Promise.resolve();
    scheduled?.();
    await expect(operation).rejects.toBeInstanceOf(TimeoutError);
    expect(receivedSignal?.aborted).toBe(true);
    expect(classifyError(new TimeoutError(25)).kind).toBe("transient-network");
  });

  it("rejects budget consumption before crossing any configured limit", () => {
    const budget = new Budget({ request: 1, output: 5 });

    budget.consume("request", 1);
    expect(() => budget.consume("request", 1)).toThrow(BudgetError);
    expect(() => budget.consume("output", 6)).toThrow(BudgetError);
    expect(budget.used("request")).toBe(1);
    expect(budget.remaining("output")).toBe(5);
    expect(() => budget.assertAvailable("request")).toThrow(BudgetError);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5])(
    "rejects invalid budget amount %s consistently",
    (amount) => {
      const budget = new Budget({ request: 10 });

      expect(() => budget.consume("request", amount)).toThrow(RangeError);
      expect(() => budget.assertAvailable("request", amount)).toThrow(RangeError);
    },
  );
});

describe("S10 serial lanes", () => {
  it("runs tasks in FIFO order and releases the lane after failure", async () => {
    const lane = new SerialLane("mutations");
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = lane.run(async () => {
      order.push("first:start");
      await firstGate;
      order.push("first:fail");
      throw new Error("write failed");
    });
    const second = lane.run(async () => {
      order.push("second");
      return "recovered";
    });

    await Promise.resolve();
    expect(order).toEqual(["first:start"]);
    releaseFirst();
    await expect(first).rejects.toThrow("write failed");
    await expect(second).resolves.toBe("recovered");
    expect(order).toEqual(["first:start", "first:fail", "second"]);
  });

  it("keeps separately named read and mutation lanes independent", async () => {
    const reads = new SerialLane("reads");
    const mutations = new SerialLane("mutations");
    const order: string[] = [];

    await Promise.all([
      reads.run(async () => order.push("read")),
      mutations.run(async () => order.push("mutation")),
    ]);

    expect(order).toEqual(["read", "mutation"]);
    expect(reads.name).toBe("reads");
    expect(mutations.name).toBe("mutations");
  });
});

describe("S10 ResiliencePolicy", () => {
  it("composes budget, timeout, retry, and a named lane", async () => {
    const events: StreamEvent[] = [];
    const policy = new ResiliencePolicy({
      budget: new Budget({ request: 1 }),
      lane: new SerialLane("requests"),
      timeoutMs: 100,
      retry: {
        maxAttempts: 2,
        sleep: async () => undefined,
        onEvent: (event) => events.push(event),
      },
    });
    let attempts = 0;

    await expect(
      policy.run(
        async () => {
          attempts += 1;
          if (attempts === 1) {
            throw Object.assign(new Error("temporary"), { status: 503 });
          }
          return "ok";
        },
        { kind: "request" },
      ),
    ).resolves.toBe("ok");

    expect(attempts).toBe(2);
    expect(events[0]).toMatchObject({ type: "retry", errorKind: "transient-network" });
  });
});
