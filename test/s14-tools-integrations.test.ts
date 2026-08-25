import { describe, expect, it, vi } from "vitest";

import { ToolExecutor, type ToolCall } from "../src/pi-runtime/tools/executor.js";
import { ExecutionLane } from "../src/pi-runtime/tools/execution-lanes.js";
import {
  FakeMcpAdapter,
  FakeMcpServer,
  McpAdapterError,
} from "../src/pi-runtime/integrations/fake-mcp.js";
import {
  ContainerPolicyError,
  DockerContainerAdapter,
  type CommandRunner,
  renderDockerCommand,
} from "../src/pi-runtime/integrations/container.js";

async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const event of events) result.push(event);
  return result;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function createDelayedSerialLane(onSettled: () => void): ExecutionLane {
  type Item = {
    task: () => unknown | Promise<unknown>;
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
  };
  const queue: Item[] = [];
  let active = false;

  const drain = (): void => {
    if (active) return;
    const item = queue.shift();
    if (!item) return;
    active = true;
    setTimeout(() => {
      void Promise.resolve()
        .then(item.task)
        .then(
          (value) => item.resolve(value),
          (error: unknown) => item.reject(error),
        )
        .then(
          () => {
            active = false;
            onSettled();
            drain();
          },
          () => {
            active = false;
            onSettled();
            drain();
          },
        );
    }, 5);
  };

  return {
    run<T>(_kind: "read" | "write", task: () => T | Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        queue.push({
          task,
          resolve: resolve as (value: unknown) => void,
          reject,
        });
        drain();
      });
    },
  } as unknown as ExecutionLane;
}

describe("S14 parallel tool execution", () => {
  it("limits concurrent reads to the configured lane capacity", async () => {
    let active = 0;
    let peak = 0;
    const calls: ToolCall[] = Array.from({ length: 5 }, (_, index) => ({
      id: `read-${index}`,
      name: "read",
      kind: "read",
      execute: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 3));
        active -= 1;
        return index;
      },
    }));

    await collect(new ToolExecutor({ readConcurrency: 2 }).executeBatch(calls, {}));

    expect(peak).toBe(2);
  });

  it("runs reads concurrently but persists completed results in source order", async () => {
    const order: string[] = [];
    const first = deferred<string>();
    const second = deferred<string>();
    const persisted: string[] = [];
    const calls: ToolCall[] = [
      {
        id: "read-1",
        name: "slow-read",
        kind: "read",
        execute: async () => {
          order.push("read-1-start");
          const value = await first.promise;
          order.push("read-1-end");
          return value;
        },
      },
      {
        id: "read-2",
        name: "fast-read",
        kind: "read",
        execute: async () => {
          order.push("read-2-start");
          const value = await second.promise;
          order.push("read-2-end");
          return value;
        },
      },
    ];
    const executor = new ToolExecutor({
      persist: async (call, result) => {
        persisted.push(`${call.id}:${result}`);
      },
    });
    const eventsPromise = collect(executor.executeBatch(calls, {}));
    await vi.waitFor(() => expect(order).toEqual(["read-1-start", "read-2-start"]));

    second.resolve("two");
    await vi.waitFor(() => expect(order).toContain("read-2-end"));
    expect(persisted).toEqual([]);
    first.resolve("one");

    const events = await eventsPromise;
    expect(persisted).toEqual(["read-1:one", "read-2:two"]);
    expect(
      events.filter((event) => event.type === "start").map((event) => event.id),
    ).toEqual(["read-1", "read-2"]);
    expect(
      events.filter((event) => event.type === "end").map((event) => event.id),
    ).toEqual(["read-1", "read-2"]);
  });

  it("times out a signal-ignorant handler and releases its lane", async () => {
    const started: string[] = [];
    const events = await collect(
      new ToolExecutor({ readConcurrency: 1, timeoutMs: 5 }).executeBatch(
        [
          {
            id: "never",
            name: "never",
            kind: "read",
            execute: async () => {
              started.push("never");
              return new Promise(() => undefined);
            },
          },
          {
            id: "after-timeout",
            name: "after-timeout",
            kind: "read",
            execute: async () => {
              started.push("after-timeout");
              return "released";
            },
          },
        ],
        {},
      ),
    );

    expect(started).toEqual(["never", "after-timeout"]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "never",
          type: "end",
          status: "failed",
          error: expect.objectContaining({ code: "timeout" }),
        }),
        expect.objectContaining({ id: "after-timeout", status: "completed" }),
      ]),
    );
  });

  it("serializes persistence even when results complete concurrently", async () => {
    let activePersistence = 0;
    let peakPersistence = 0;
    const persisted: string[] = [];

    const events = await collect(
      new ToolExecutor({
        persist: async (call) => {
          activePersistence += 1;
          peakPersistence = Math.max(peakPersistence, activePersistence);
          await new Promise((resolve) => setTimeout(resolve, 2));
          persisted.push(call.id);
          activePersistence -= 1;
        },
      }).executeBatch(
        [
          { id: "first", name: "first", kind: "read", execute: async () => "first" },
          { id: "second", name: "second", kind: "read", execute: async () => "second" },
        ],
        {},
      ),
    );

    expect(persisted).toEqual(["first", "second"]);
    expect(peakPersistence).toBe(1);
    expect(
      events.filter((event) => event.type === "end").map((event) => event.id),
    ).toEqual(["first", "second"]);
  });

  it("excludes writes from reads and keeps writes in source order", async () => {
    const active: string[] = [];
    const peak: string[][] = [];
    const calls: ToolCall[] = [
      {
        id: "read",
        name: "read",
        kind: "read",
        execute: async () => {
          active.push("read");
          peak.push([...active]);
          await new Promise((resolve) => setTimeout(resolve, 5));
          active.splice(active.indexOf("read"), 1);
          return "read";
        },
      },
      {
        id: "write-1",
        name: "write-1",
        kind: "write",
        execute: async () => {
          active.push("write-1");
          peak.push([...active]);
          await new Promise((resolve) => setTimeout(resolve, 1));
          active.splice(active.indexOf("write-1"), 1);
          return "write-1";
        },
      },
      {
        id: "write-2",
        name: "write-2",
        kind: "write",
        execute: async () => {
          active.push("write-2");
          peak.push([...active]);
          active.splice(active.indexOf("write-2"), 1);
          return "write-2";
        },
      },
    ];

    const events = await collect(new ToolExecutor().executeBatch(calls, {}));

    expect(peak).toEqual([["read"], ["write-1"], ["write-2"]]);
    expect(
      events.filter((event) => event.type === "end").map((event) => event.id),
    ).toEqual(["read", "write-1", "write-2"]);
  });

  it("does not spawn pending calls after cancellation and cleans lane state", async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const gate = deferred<string>();
    const calls: ToolCall[] = [
      {
        id: "active",
        name: "active",
        kind: "read",
        execute: async ({ signal }) => {
          started.push("active");
          signal.addEventListener("abort", () => gate.resolve("cancelled"), {
            once: true,
          });
          return gate.promise;
        },
      },
      {
        id: "pending",
        name: "pending",
        kind: "read",
        execute: async () => {
          started.push("pending");
          return "must not run";
        },
      },
    ];

    const eventsPromise = collect(
      new ToolExecutor({ readConcurrency: 1 }).executeBatch(calls, {
        signal: controller.signal,
      }),
    );
    await vi.waitFor(() => expect(started).toEqual(["active"]));
    controller.abort("stop batch");
    const events = await eventsPromise;

    expect(started).toEqual(["active"]);
    expect(events.filter((event) => event.type === "end")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "active", status: "cancelled" }),
        expect.objectContaining({ id: "pending", status: "cancelled" }),
      ]),
    );
  });

  it("terminates a signal-ignorant active handler after cancellation", async () => {
    const controller = new AbortController();
    const eventsPromise = collect(
      new ToolExecutor({ readConcurrency: 1 }).executeBatch(
        [
          {
            id: "never-cancelled",
            name: "never-cancelled",
            kind: "read",
            execute: async () => new Promise(() => undefined),
          },
          {
            id: "not-spawned",
            name: "not-spawned",
            kind: "read",
            execute: async () => "must not run",
          },
        ],
        { signal: controller.signal },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 1));
    controller.abort("cancel batch");

    const events = await eventsPromise;
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "never-cancelled", status: "cancelled" }),
        expect.objectContaining({ id: "not-spawned", status: "cancelled" }),
      ]),
    );
  });

  it("aborts a timed-out handler before it can perform its side effect", async () => {
    let sideEffect = false;
    const events = await collect(
      new ToolExecutor({ timeoutMs: 5 }).executeBatch([
        {
          id: "abortable",
          name: "abortable",
          kind: "read",
          execute: async ({ signal }) => {
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
            if (!signal.aborted) sideEffect = true;
            return "cancelled";
          },
        },
      ]),
    );

    expect(sideEffect).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ status: "failed" }));
  });

  it("aborts active handlers when an event consumer stops early", async () => {
    let aborted = false;
    const batch = new ToolExecutor().executeBatch([
      {
        id: "consumer-stop",
        name: "consumer-stop",
        kind: "read",
        execute: async ({ signal }) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return "stopped";
        },
      },
    ]);
    const iterator = batch[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({ value: { type: "start" } });
    await iterator.return?.();

    expect(aborted).toBe(true);
  });

  it("awaits every scheduled lane task before early iterator cleanup completes", async () => {
    const started: string[] = [];
    const persisted: string[] = [];
    let laneTasksSettled = 0;
    const gate = deferred<string>();
    const lane = createDelayedSerialLane(() => {
      laneTasksSettled += 1;
    });
    const batch = new ToolExecutor({
      lane,
      persist: async (call) => {
        persisted.push(call.id);
      },
    }).executeBatch([
      {
        id: "active",
        name: "active",
        kind: "read",
        execute: async ({ signal }) => {
          started.push("active");
          signal.addEventListener("abort", () => gate.resolve("stopped"), {
            once: true,
          });
          return gate.promise;
        },
      },
      {
        id: "queued",
        name: "queued",
        kind: "read",
        execute: async () => {
          started.push("queued");
          return "must not dispatch";
        },
      },
    ]);
    const iterator = batch[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: "start", id: "active" },
    });
    await iterator.return?.();

    expect(laneTasksSettled).toBe(2);
    expect(started).toEqual(["active"]);
    expect(persisted).toEqual([]);
  });

  it("does not persist a non-cooperative handler after consumer cancellation", async () => {
    const gate = deferred<string>();
    let aborted = false;
    let finished = false;
    const persisted: string[] = [];
    const batch = new ToolExecutor({
      persist: async (call) => {
        persisted.push(call.id);
      },
    }).executeBatch([
      {
        id: "non-cooperative",
        name: "non-cooperative",
        kind: "read",
        execute: async ({ signal }) => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
          try {
            return await gate.promise;
          } finally {
            finished = true;
          }
        },
      },
    ]);
    const iterator = batch[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: "start", id: "non-cooperative" },
    });
    await iterator.return?.();

    expect(aborted).toBe(true);
    expect(finished).toBe(false);
    expect(persisted).toEqual([]);

    gate.resolve("late result");
    await vi.waitFor(() => expect(finished).toBe(true));
    expect(persisted).toEqual([]);
  });

  it("skips persistence after parent cancellation while retaining completed results", async () => {
    const controller = new AbortController();
    const persisted: string[] = [];
    const events = await collect(
      new ToolExecutor({
        persist: async (call) => {
          persisted.push(call.id);
          if (call.id === "first") controller.abort("stop persistence");
        },
      }).executeBatch(
        [
          { id: "first", name: "first", kind: "read", execute: async () => "one" },
          { id: "second", name: "second", kind: "read", execute: async () => "two" },
        ],
        { signal: controller.signal },
      ),
    );

    expect(persisted).toEqual(["first"]);
    expect(events.filter((event) => event.type === "end")).toEqual([
      expect.objectContaining({ id: "first", status: "completed" }),
      expect.objectContaining({ id: "second", status: "completed" }),
    ]);
  });

  it("honors a termination hint and reports updates", async () => {
    const updates: string[] = [];
    const calls: ToolCall[] = [
      {
        id: "stop",
        name: "stop",
        kind: "read",
        update: (emit) => {
          updates.push("progress");
          emit("progress");
        },
        execute: async () => ({ value: "done", terminationHint: "stop" as const }),
      },
      {
        id: "not-started",
        name: "not-started",
        kind: "read",
        execute: async () => "must not run",
      },
    ];

    const events = await collect(
      new ToolExecutor({ readConcurrency: 1 }).executeBatch(calls, {
        terminationHint: "stop-after-result",
      }),
    );

    expect(updates).toEqual(["progress"]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "stop", type: "end", terminationHint: "stop" }),
        expect.objectContaining({ id: "not-started", type: "end", status: "skipped" }),
      ]),
    );
  });

  it("serializes direct lane writes and rejects invalid lane kinds", async () => {
    const lane = new ExecutionLane({ readConcurrency: 2 });
    const running: string[] = [];
    const task = async (name: string) => {
      running.push(name);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running.splice(running.indexOf(name), 1);
      return name;
    };

    await expect(
      Promise.all([
        lane.run("write", () => task("one")),
        lane.run("write", () => task("two")),
      ]),
    ).resolves.toEqual(["one", "two"]);
    expect(running).toEqual([]);
    await expect(lane.run("invalid" as never, () => "nope")).rejects.toThrow(
      "Unknown execution lane",
    );
  });

  it("collects failures by default and supports deterministic fail-fast", async () => {
    const collectStarted: string[] = [];
    const collected = await collect(
      new ToolExecutor({ readConcurrency: 1 }).executeBatch(
        [
          {
            id: "fail",
            name: "fail",
            kind: "read",
            execute: async () => {
              throw new Error("failed");
            },
          },
          {
            id: "continues",
            name: "continues",
            kind: "read",
            execute: async () => {
              collectStarted.push("continues");
              return "ok";
            },
          },
        ],
        {},
      ),
    );
    expect(collected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "fail", status: "failed" }),
        expect.objectContaining({ id: "continues", status: "completed" }),
      ]),
    );
    expect(collectStarted).toEqual(["continues"]);

    const failFastStarted: string[] = [];
    const failFast = await collect(
      new ToolExecutor({ readConcurrency: 1, failurePolicy: "fail-fast" }).executeBatch(
        [
          {
            id: "fail-fast",
            name: "fail-fast",
            kind: "read",
            execute: async () => {
              throw new Error("failed");
            },
          },
          {
            id: "blocked",
            name: "blocked",
            kind: "read",
            execute: async () => {
              failFastStarted.push("blocked");
              return "must not run";
            },
          },
        ],
        {},
      ),
    );
    expect(failFastStarted).toEqual([]);
    expect(failFast).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "fail-fast", status: "failed" }),
        expect.objectContaining({ id: "blocked", status: "cancelled" }),
      ]),
    );
  });

  it("rejects malformed and duplicate calls before dispatch", async () => {
    let dispatched = false;
    const events = await collect(
      new ToolExecutor().executeBatch(
        [
          null as never,
          { name: "missing-id", kind: "read", execute: async () => "no" } as never,
          {
            id: "duplicate",
            name: "first",
            kind: "read",
            execute: async () => {
              dispatched = true;
              return "no";
            },
          },
          {
            id: "duplicate",
            name: "second",
            kind: "read",
            execute: async () => "no",
          },
        ],
        {},
      ),
    );

    expect(dispatched).toBe(false);
    expect(events.filter((event) => event.type === "start")).toEqual([]);
    expect(events.filter((event) => event.type === "end")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: null,
          status: "failed",
          error: expect.objectContaining({ code: "invalid-call" }),
        }),
        expect.objectContaining({
          id: "duplicate",
          status: "failed",
          error: expect.objectContaining({ code: "duplicate-call-id" }),
        }),
      ]),
    );
    expect(events.filter((event) => event.type === "end")).toHaveLength(4);
    const emptyId = await collect(
      new ToolExecutor().executeBatch(
        [{ id: "", name: "bad", kind: "read", execute: async () => "no" }],
        {},
      ),
    );
    expect(emptyId[0]).toMatchObject({
      type: "end",
      id: "",
      error: { code: "invalid-call" },
    });
  });
});

describe("S14 fake MCP adapter", () => {
  it("maps namespaced schemas and preserves request/notification framing", async () => {
    const server = new FakeMcpServer();
    server.registerTool({
      name: "lookup",
      description: "Look up a value",
      inputSchema: { type: "object", properties: { key: { type: "string" } } },
      execute: async (input) => ({ value: input.key }),
    });
    const adapter = new FakeMcpAdapter({ server, namespace: "local" });

    await adapter.connect();
    await expect(adapter.discover()).resolves.toEqual([
      expect.objectContaining({ name: "local.lookup", namespace: "local" }),
    ]);
    await expect(adapter.execute("local.lookup", { key: "answer" })).resolves.toEqual({
      content: { value: "answer" },
      isError: false,
    });
    expect(server.receivedFrames).toEqual([
      expect.stringContaining('"method":"initialize"'),
      expect.stringContaining('"method":"tools/list"'),
      expect.stringContaining('"method":"tools/call"'),
    ]);
    await adapter.close();
    expect(server.receivedFrames.at(-1)).toContain('"method":"notifications/close"');
  });

  it("returns structured timeout, cancellation, and disconnect errors", async () => {
    const server = new FakeMcpServer();
    const gate = deferred<unknown>();
    server.registerTool({
      name: "wait",
      inputSchema: { type: "object" },
      execute: (_input, { signal }) => {
        signal.addEventListener("abort", () => gate.resolve(undefined), { once: true });
        return gate.promise;
      },
    });
    const adapter = new FakeMcpAdapter({ server, namespace: "fake", timeoutMs: 5 });
    await adapter.connect();

    await expect(adapter.execute("fake.wait", {})).rejects.toMatchObject({
      code: "timeout",
    });
    const controller = new AbortController();
    const pending = adapter.execute("fake.wait", {}, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });

    server.disconnect();
    await expect(adapter.discover()).rejects.toMatchObject({ code: "disconnected" });
    expect(
      server.receivedFrames.some((frame) => frame.includes("notifications/cancelled")),
    ).toBe(true);
  });

  it("correlates one response to one safe request id", async () => {
    const wrongIdServer = new FakeMcpServer({
      responseTransform: (request, response) => {
        if (request.method !== "tools/call") return response;
        const parsed = JSON.parse(response) as Record<string, unknown>;
        parsed.id = "wrong-id";
        return `${JSON.stringify(parsed)}\n`;
      },
    });
    wrongIdServer.registerTool({
      name: "lookup",
      inputSchema: { type: "object" },
      execute: async () => "ok",
    });
    const wrongIdAdapter = new FakeMcpAdapter({
      server: wrongIdServer,
      namespace: "wrong",
    });
    await wrongIdAdapter.connect();
    await expect(wrongIdAdapter.execute("wrong.lookup", {})).rejects.toMatchObject({
      code: "protocol",
    });

    const multipleServer = new FakeMcpServer({
      responseTransform: (request, response) =>
        request.method === "tools/call" ? [response, response] : response,
    });
    multipleServer.registerTool({
      name: "lookup",
      inputSchema: { type: "object" },
      execute: async () => "ok",
    });
    const multipleAdapter = new FakeMcpAdapter({
      server: multipleServer,
      namespace: "multiple",
    });
    await multipleAdapter.connect();
    await expect(multipleAdapter.execute("multiple.lookup", {})).rejects.toMatchObject({
      code: "protocol",
    });

    await expect(
      multipleServer.receive(
        `${JSON.stringify({ jsonrpc: "2.0", id: true, method: "tools/list" })}\n`,
      ),
    ).rejects.toMatchObject({ code: "protocol" });
  });

  it("validates discovery schemas, supports scalar cancellation ids, and closes safely", async () => {
    const malformedServer = new FakeMcpServer({
      responseTransform: (request, response) => {
        if (request.method !== "tools/list") return response;
        const parsed = JSON.parse(response) as { result: { tools: unknown[] } };
        parsed.result.tools.push({ name: "malformed", inputSchema: "not-an-object" });
        return `${JSON.stringify(parsed)}\n`;
      },
    });
    malformedServer.registerTool({
      name: "valid",
      inputSchema: { type: "object" },
      execute: async () => "ok",
    });
    const malformedAdapter = new FakeMcpAdapter({
      server: malformedServer,
      namespace: "schema",
    });
    await malformedAdapter.connect();
    await expect(malformedAdapter.discover()).rejects.toMatchObject({
      code: "protocol",
    });

    const cancellationServer = new FakeMcpServer();
    const cancellation = deferred<unknown>();
    cancellationServer.registerTool({
      name: "wait",
      inputSchema: { type: "object" },
      execute: (_input, { signal }) => {
        signal.addEventListener("abort", () => cancellation.resolve(undefined), {
          once: true,
        });
        return cancellation.promise;
      },
    });
    const response = cancellationServer.receive(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "wait", arguments: {} },
      })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 1));
    await cancellationServer.receive(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 7 },
      })}\n`,
    );
    await expect(response).resolves.toContain('"code":"cancelled"');

    const closeServer = new FakeMcpServer({ failClose: true });
    const closeAdapter = new FakeMcpAdapter({
      server: closeServer,
      namespace: "close",
    });
    await closeAdapter.connect();
    await expect(
      Promise.all([closeAdapter.close(), closeAdapter.close()]),
    ).resolves.toEqual([undefined, undefined]);
    await expect(closeAdapter.close()).resolves.toBeUndefined();
    await expect(closeAdapter.discover()).rejects.toMatchObject({
      code: "not-connected",
    });
  });

  it("exposes server failures as structured MCP errors", async () => {
    const server = new FakeMcpServer();
    server.registerTool({
      name: "fail",
      inputSchema: { type: "object" },
      execute: () => {
        throw new Error("fixture failed");
      },
    });
    const adapter = new FakeMcpAdapter({ server, namespace: "fake" });
    await adapter.connect();

    await expect(adapter.execute("fake.fail", {})).rejects.toEqual(
      expect.objectContaining({ code: "tool-failed", message: "fixture failed" }),
    );
    await expect(adapter.execute("other.fail", {})).rejects.toBeInstanceOf(
      McpAdapterError,
    );
  });
});

describe("S14 container adapter contract", () => {
  const policy = {
    image: "node:22",
    mount: { source: "/workspace/project", target: "/workspace", readOnly: true },
    network: "none" as const,
    user: "1000:1000",
    timeoutMs: 10_000,
    capabilities: { drop: ["ALL"] },
  };

  it("renders validated Docker capabilities without shell interpolation", () => {
    expect(renderDockerCommand(policy, ["node", "-e", "console.log('ok')"])).toEqual([
      "docker",
      "run",
      "--rm",
      "--network",
      "none",
      "--user",
      "1000:1000",
      "--mount",
      "type=bind,source=/workspace/project,target=/workspace,readonly",
      "--stop-timeout",
      "10",
      "--cap-drop",
      "ALL",
      "node:22",
      "node",
      "-e",
      "console.log('ok')",
    ]);
  });

  it("validates mount, network, user, command, and timeout policy", async () => {
    const runner: CommandRunner = {
      run: vi.fn(async () => ({ stdout: "container-1\n" })),
    };
    const adapter = new DockerContainerAdapter({ runner });
    await expect(adapter.prepare(policy)).resolves.toMatchObject({ id: "container-1" });
    await expect(
      adapter.exec({ id: "container-1" }, ["node", "--version"]),
    ).resolves.toEqual({
      stdout: "container-1\n",
    });
    await expect(adapter.cleanup({ id: "container-1" })).resolves.toEqual({
      stdout: "container-1\n",
    });

    await expect(
      adapter.prepare({ ...policy, mount: { ...policy.mount, source: "relative" } }),
    ).rejects.toBeInstanceOf(ContainerPolicyError);
    await expect(
      adapter.prepare({ ...policy, network: "public" as never }),
    ).rejects.toBeInstanceOf(ContainerPolicyError);
    await expect(adapter.prepare({ ...policy, user: "" })).rejects.toBeInstanceOf(
      ContainerPolicyError,
    );
    await expect(adapter.exec({ id: "container-1" }, [])).rejects.toBeInstanceOf(
      ContainerPolicyError,
    );
    await expect(adapter.prepare({ ...policy, timeoutMs: 0 })).rejects.toBeInstanceOf(
      ContainerPolicyError,
    );
    await expect(
      adapter.prepare({
        ...policy,
        mount: { ...policy.mount, source: "/workspace/../bad" },
      }),
    ).rejects.toBeInstanceOf(ContainerPolicyError);
    await expect(
      adapter.prepare({
        ...policy,
        mount: { ...policy.mount, target: "/workspace,bad" },
      }),
    ).rejects.toBeInstanceOf(ContainerPolicyError);
    await expect(
      adapter.prepare({ ...policy, image: "-bad-image" }),
    ).rejects.toBeInstanceOf(ContainerPolicyError);
    await expect(adapter.exec({ id: "-bad-id" }, ["node"])).rejects.toBeInstanceOf(
      ContainerPolicyError,
    );
    await expect(
      adapter.exec({ id: "container-1" }, ["node", "\n"]),
    ).rejects.toBeInstanceOf(ContainerPolicyError);
    expect(runner.run).toHaveBeenCalledTimes(3);
  });
});
