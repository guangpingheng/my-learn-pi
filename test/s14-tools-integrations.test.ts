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
    ).toEqual(["read-2", "read-1"]);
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
    expect(runner.run).toHaveBeenCalledTimes(3);
  });
});
