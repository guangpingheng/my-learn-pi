import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import {
  parseJsonEvents,
  JsonEventWriter,
} from "../src/pi-runtime/transport/json-events.js";
import {
  RpcServer,
  type RpcNotification,
  type RpcResponse,
} from "../src/pi-runtime/transport/rpc-server.js";
import {
  createAgentSession,
  type AgentSession,
  type AgentSessionState,
} from "../src/pi-runtime/transport/sdk.js";
import { parseCliArgs, runCli } from "../projects/my-pi/src/cli.js";
import { FakeProvider } from "../src/testing/fake-provider.js";
import type { StreamEvent } from "../src/protocol/events.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-s14-transport-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of iterable) values.push(value);
  return values;
}

function request(
  id: string | number,
  method: string,
  params?: Record<string, unknown>,
) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
}

function fakeSession(): AgentSession {
  const state: AgentSessionState = {
    status: "idle",
    sessionId: "session-fake",
    events: [],
    steering: [],
    followUp: [],
    settings: { model: "fixture-model" },
    resources: {},
    model: { id: "fixture-model" },
    models: [],
  };
  const listeners = new Set<(event: StreamEvent) => void | Promise<void>>();
  return {
    async prompt(task) {
      const events: StreamEvent[] = [
        { type: "status", status: task },
        { type: "done", reason: "stop" },
      ];
      for (const event of events) {
        state.events.push(event);
        for (const listener of listeners) await listener(event);
      }
      return events;
    },
    async abort() {
      state.status = "idle";
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState() {
      return structuredClone(state);
    },
    async close() {
      state.status = "closed";
    },
    steer(message) {
      state.steering.push(message);
      return state.steering.length;
    },
    followUp(message) {
      state.followUp.push(message);
      return state.followUp.length;
    },
  };
}

describe("S14 JSON transport", () => {
  it("writes replayable JSON events with strict LF framing", () => {
    const chunks: string[] = [];
    const writer = new JsonEventWriter({ sink: (chunk) => chunks.push(chunk) });
    const event: StreamEvent = { type: "text-delta", text: "line\n世界" };

    const line = writer.write(event);

    expect(line).toBe(`${JSON.stringify(event)}\n`);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.endsWith("\n\n")).toBe(false);
    expect(chunks).toEqual([line]);
    expect(parseJsonEvents(line)).toEqual([event]);
  });

  it("rejects non-JSON event values instead of emitting unsafe output", () => {
    const writer = new JsonEventWriter();

    expect(() => writer.write({ type: "bad", value: Number.NaN } as never)).toThrow(
      /JSON/i,
    );
  });
});

describe("S14 JSON-RPC transport", () => {
  it("preserves request ids, event order, and isolates malformed requests", async () => {
    const server = new RpcServer({ session: fakeSession() });

    const prompt = await collect<RpcResponse | RpcNotification>(
      server.handleLine(request("prompt-1", "prompt", { task: "hello" })),
    );
    expect(prompt).toEqual([
      {
        jsonrpc: "2.0",
        method: "event",
        params: {
          sessionId: "session-fake",
          event: { type: "status", status: "hello" },
        },
      },
      {
        jsonrpc: "2.0",
        method: "event",
        params: { sessionId: "session-fake", event: { type: "done", reason: "stop" } },
      },
      { jsonrpc: "2.0", id: "prompt-1", result: { ok: true } },
    ]);

    const malformed = await collect(server.handleLine('{"jsonrpc":"2.0","id":7'));
    expect(malformed).toEqual([
      {
        jsonrpc: "2.0",
        id: 7,
        error: { code: -32700, message: "Parse error" },
      },
    ]);

    const unknown = await collect(server.handleLine(request(8, "missing.method")));
    expect(unknown).toEqual([
      {
        jsonrpc: "2.0",
        id: 8,
        error: { code: -32601, message: "Method not found: missing.method" },
      },
    ]);
  });

  it("handles notification and queue commands without inventing response ids", async () => {
    const server = new RpcServer({ session: fakeSession() });

    expect(
      await collect(
        server.handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "steer",
            params: { message: "prioritize tests" },
          }),
        ),
      ),
    ).toEqual([]);
    expect(
      await collect(
        server.handleLine(request(2, "follow-up", { message: "summarize" })),
      ),
    ).toEqual([{ jsonrpc: "2.0", id: 2, result: { queued: 1 } }]);
  });

  it("serves abort and session, model, settings, and resource queries", async () => {
    const server = new RpcServer({ session: fakeSession() });

    await expect(collect(server.handleLine(request(1, "abort")))).resolves.toEqual([
      { jsonrpc: "2.0", id: 1, result: { aborted: true } },
    ]);
    await expect(
      collect(server.handleLine(request(2, "session.get"))),
    ).resolves.toEqual([
      expect.objectContaining({
        jsonrpc: "2.0",
        id: 2,
        result: expect.objectContaining({ sessionId: "session-fake" }),
      }),
    ]);
    await expect(collect(server.handleLine(request(3, "model.list")))).resolves.toEqual(
      [{ jsonrpc: "2.0", id: 3, result: [] }],
    );
    await expect(
      collect(server.handleLine(request(4, "settings.get"))),
    ).resolves.toEqual([{ jsonrpc: "2.0", id: 4, result: { model: "fixture-model" } }]);
    await expect(
      collect(server.handleLine(request(5, "resource.list"))),
    ).resolves.toEqual([{ jsonrpc: "2.0", id: 5, result: {} }]);
  });

  it("rejects CR framing while keeping later requests usable", async () => {
    const server = new RpcServer({ session: fakeSession() });

    await expect(
      collect(server.handleLine(`${request(1, "session.get")}\r`)),
    ).resolves.toEqual([
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Request must be one LF-delimited line" },
      },
    ]);
    await expect(
      collect(server.handleLine(request(2, "session.get"))),
    ).resolves.toHaveLength(1);
  });
});

describe("S14 CLI transport modes", () => {
  it("parses JSON and RPC modes without forwarding transport values as run modes", () => {
    expect(
      parseCliArgs(["--mode", "json", "task"], { interactive: false }),
    ).toMatchObject({
      mode: "json",
      json: true,
      configArgv: ["--output", "json"],
    });
    expect(parseCliArgs(["--mode", "rpc"], { interactive: false })).toMatchObject({
      mode: "rpc",
      json: false,
      configArgv: ["--output", "text"],
    });
  });

  it("serves RPC requests over an in-memory LF stream without a provider key", async () => {
    const root = await temporaryDirectory();
    const output: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (chunk: Buffer) => output.push(chunk.toString("utf8")));
    const code = await runCli(["--mode", "rpc", "--workspace", root], {
      interactive: false,
      provider: new FakeProvider([{ type: "text-delta", text: "reply" }]),
      input: Readable.from([`${request(9, "prompt", { task: "hello" })}\n`]),
      stdout,
      stderr: new PassThrough(),
      signalHandlers: { on: () => undefined, off: () => undefined },
    });

    const lines = output
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(code).toBe(0);
    expect(lines.at(-1)).toEqual({ jsonrpc: "2.0", id: 9, result: { ok: true } });
    expect(lines.slice(0, -1).map((line) => line.method)).toEqual([
      "event",
      "event",
      "event",
    ]);
  });
});

describe("S14 SDK transport", () => {
  it("runs an in-memory session, replays events to subscribers, and closes idempotently", async () => {
    const root = await temporaryDirectory();
    const session = await createAgentSession({
      provider: new FakeProvider([{ type: "text-delta", text: "hello" }]),
      workspaceRoot: root,
      sessionRoot: join(root, "sessions"),
      inMemory: true,
    });
    const received: StreamEvent[] = [];
    const unsubscribe = session.subscribe(async (event) => {
      await Promise.resolve();
      received.push(event);
    });

    const events = await session.prompt("hello");

    expect(events).toEqual(received);
    expect(events.at(-1)).toEqual({ type: "done", reason: "stream-ended" });
    expect(session.getState()).toMatchObject({ status: "idle", events });
    unsubscribe();
    await session.close();
    await session.close();
    expect(session.getState().status).toBe("closed");
  });

  it("waits for slow subscribers to preserve backpressure and order", async () => {
    const root = await temporaryDirectory();
    const session = await createAgentSession({
      provider: new FakeProvider([
        { type: "text-delta", text: "one" },
        { type: "text-delta", text: "two" },
      ]),
      workspaceRoot: root,
      sessionRoot: join(root, "sessions"),
      inMemory: true,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const received: string[] = [];
    session.subscribe(async (event) => {
      received.push(event.type);
      if (event.type === "text-delta" && event.text === "one") await gate;
    });

    let settled = false;
    const prompt = session.prompt("hello").then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await prompt;
    expect(received).toEqual(["text-delta", "text-delta", "text-delta", "done"]);
    await session.close();
  });
});
