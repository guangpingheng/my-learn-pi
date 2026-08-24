import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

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
import { SessionManager } from "../projects/my-pi/src/session/session-manager.js";
import { ResourceLoader } from "../src/pi-runtime/resources/resource-loader.js";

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

function controlledSession(): {
  session: AgentSession;
  started: Promise<void>;
  release: () => void;
  aborted: () => boolean;
} {
  let start!: () => void;
  let release!: () => void;
  let isAborted = false;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const base = fakeSession();
  return {
    session: {
      ...base,
      async prompt() {
        start();
        await waiting;
        return [{ type: "done", reason: isAborted ? "aborted" : "stop" }];
      },
      async abort() {
        isAborted = true;
      },
    },
    started,
    release,
    aborted: () => isAborted,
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

  it("uses a schema and redaction boundary for extension events", () => {
    const writer = new JsonEventWriter();
    const line = writer.write({
      type: "extension-ui-request",
      request: {
        title: "private prompt",
        apiKey: "fixture-value-a",
        authorization: "Bearer fixture-value-b",
      },
    });

    expect(parseJsonEvents(line)).toEqual([
      {
        type: "extension-ui-request",
        request: {
          title: "[REDACTED]",
          apiKey: "[REDACTED]",
          authorization: "[REDACTED]",
        },
      },
    ]);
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
        id: 1,
        error: { code: -32600, message: "Request must be one LF-delimited line" },
      },
    ]);
    await expect(
      collect(server.handleLine(request(2, "session.get"))),
    ).resolves.toHaveLength(1);
  });

  it("routes abort around a blocked prompt and preserves both request ids", async () => {
    const controlled = controlledSession();
    const server = new RpcServer({ session: controlled.session });
    const prompt = collect(server.handleLine(request(10, "prompt", { task: "long" })));
    await controlled.started;

    const abort = await collect(server.handleLine(request(11, "abort")));
    expect(controlled.aborted()).toBe(true);
    expect(abort).toEqual([{ jsonrpc: "2.0", id: 11, result: { aborted: true } }]);

    controlled.release();
    await expect(prompt).resolves.toEqual([
      {
        jsonrpc: "2.0",
        method: "event",
        params: {
          sessionId: "session-fake",
          event: { type: "done", reason: "aborted" },
        },
      },
      { jsonrpc: "2.0", id: 10, result: { ok: true } },
    ]);
  });

  it("returns a successful closed response for repeated close requests", async () => {
    const server = new RpcServer({ session: fakeSession() });

    await expect(collect(server.handleLine(request(20, "close")))).resolves.toEqual([
      { jsonrpc: "2.0", id: 20, result: { closed: true } },
    ]);
    await expect(collect(server.handleLine(request(21, "close")))).resolves.toEqual([
      { jsonrpc: "2.0", id: 21, result: { closed: true } },
    ]);
  });

  it("redacts RPC state and error messages before serialization", async () => {
    const session = fakeSession();
    const state = session.getState();
    state.settings = {
      apiKey: "fixture-value-a",
      authorization: "Bearer fixture-value-b",
      prompt: "private prompt",
    };
    state.resources = { privateSession: { content: "private content" } };
    state.error = "request failed with Bearer fixture-value-b";
    session.getState = () => structuredClone(state);
    const server = new RpcServer({ session });

    const result = await collect(server.handleLine(request(22, "session.get")));
    const encoded = JSON.stringify(result);
    expect(encoded).not.toContain("fixture-value-a");
    expect(encoded).not.toContain("fixture-value-b");
    expect(encoded).not.toContain("private prompt");
    expect(encoded).not.toContain("private content");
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

  it("reads a later abort line while an RPC prompt is still active", async () => {
    const root = await temporaryDirectory();
    const output: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (chunk: Buffer) => output.push(chunk.toString("utf8")));
    const provider = {
      async *stream(_request: unknown, signal?: AbortSignal) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        if (signal?.aborted) return;
        yield { type: "done", reason: "stop" } as const;
      },
    };

    const code = await runCli(["--mode", "rpc", "--workspace", root], {
      interactive: false,
      provider: provider as never,
      input: Readable.from([
        `${request(30, "prompt", { task: "long" })}\n`,
        `${request(31, "abort")}\n`,
      ]),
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
    expect(lines).toContainEqual({ jsonrpc: "2.0", id: 31, result: { aborted: true } });
    expect(lines).toContainEqual({ jsonrpc: "2.0", id: 30, result: { ok: true } });
  });

  it("redacts RPC extension UI titles and generic token fields", async () => {
    const root = await temporaryDirectory();
    const output: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (chunk: Buffer) => output.push(chunk.toString("utf8")));

    const code = await runCli(["--mode", "rpc", "--workspace", root], {
      interactive: false,
      provider: new FakeProvider([]),
      input: Readable.from([`${request(32, "prompt", { task: "run" })}\n`]),
      createApp: (options) =>
        ({
          run: async function* () {
            await options.extensionHostOptions?.uiRequestSink?.({
              id: "rpc-ui-1",
              title: "private prompt text",
              payload: {
                token: "fixture-value-c",
                nested: { accessToken: "fixture-value-d" },
              },
            });
            yield { type: "done", reason: "stop" };
          },
        }) as never,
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
    expect(lines).toContainEqual({
      jsonrpc: "2.0",
      method: "extension-ui-request",
      params: {
        request: {
          id: "rpc-ui-1",
          title: "[REDACTED]",
          payload: {
            token: "[REDACTED]",
            nested: { accessToken: "[REDACTED]" },
          },
        },
      },
    });
  });

  it("keeps every JSON CLI record replayable, including extension UI fallback", async () => {
    const root = await temporaryDirectory();
    const output: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (chunk: Buffer) => output.push(chunk.toString("utf8")));

    const code = await runCli(["--mode", "json", "task", "--workspace", root], {
      interactive: false,
      provider: new FakeProvider([]),
      createApp: (options) =>
        ({
          run: async function* () {
            await options.extensionHostOptions?.uiRequestSink?.({
              id: "ui-1",
              title: "private prompt",
              payload: { apiKey: "fixture-value-a" },
            });
            yield { type: "done", reason: "stop" };
          },
        }) as never,
      stdout,
      stderr: new PassThrough(),
      signalHandlers: { on: () => undefined, off: () => undefined },
    });

    const events = parseJsonEvents(output.join(""));
    expect(code).toBe(0);
    expect(events).toEqual([
      {
        type: "extension-ui-request",
        request: {
          id: "ui-1",
          title: "[REDACTED]",
          payload: { apiKey: "[REDACTED]" },
        },
      },
      { type: "done", reason: "stop" },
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

  it("cancels queued steering and follow-up turns when the active prompt aborts", async () => {
    const root = await temporaryDirectory();
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = {
      run: (task: string, options?: { signal?: AbortSignal }) =>
        (async function* () {
          calls.push(task);
          await gate;
          if (!options?.signal?.aborted) yield { type: "done", reason: "stop" };
        })(),
    } as never;
    const session = await createAgentSession({
      app,
      workspaceRoot: root,
      inMemory: true,
    });

    const prompt = session.prompt("first");
    await Promise.resolve();
    session.steer("steer me");
    session.followUp("follow me");
    const abort = session.abort();
    release();
    await abort;
    await prompt;

    expect(calls).toEqual(["first"]);
    expect(session.getState()).toMatchObject({ steering: [], followUp: [] });
    await session.close();
  });

  it("reopens persisted SDK state and resumes the injected session manager", async () => {
    const root = await temporaryDirectory();
    const manager = new SessionManager({ root: join(root, "sessions") });
    const resourceOptions = {
      cwd: root,
      disabled: {
        skills: true,
        prompts: true,
        extensions: true,
        themes: true,
        keybindings: true,
        settings: true,
        packages: true,
      },
    } as const;
    const first = await createAgentSession({
      provider: new FakeProvider([{ type: "text-delta", text: "first" }]),
      workspaceRoot: root,
      sessionRoot: join(root, "sessions"),
      sessionManager: manager,
      resourceLoader: new ResourceLoader(resourceOptions),
      sessionId: "persisted-session",
    });
    await first.prompt("first task");
    const persistedEvents = first.getState().events;
    await first.close();

    const second = await createAgentSession({
      provider: new FakeProvider([{ type: "text-delta", text: "second" }]),
      workspaceRoot: root,
      sessionRoot: join(root, "sessions"),
      sessionManager: manager,
      resourceLoader: new ResourceLoader(resourceOptions),
      sessionId: "persisted-session",
    });
    expect(second.getState()).toMatchObject({
      sessionId: "persisted-session",
      events: persistedEvents,
    });
    expect(second.getState()).not.toHaveProperty("messages");
    await second.prompt("second task");
    expect(second.getState().events.length).toBeGreaterThan(persistedEvents.length);
    await second.close();
  });

  it("does not discover default resources for in-memory sessions", async () => {
    const root = await temporaryDirectory();
    const discover = vi.spyOn(ResourceLoader.prototype, "discover");
    try {
      const session = await createAgentSession({
        provider: new FakeProvider([]),
        workspaceRoot: root,
        inMemory: true,
      });
      expect(discover).not.toHaveBeenCalled();
      await session.close();
    } finally {
      discover.mockRestore();
    }
  });
});
