import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ModelProvider, ModelRequest } from "../src/llm/provider.js";
import type { StreamEvent } from "../src/protocol/events.js";
import { JsonlSessionStore } from "../sessions/zh/s04-sessions/jsonl-session-store.js";
import {
  recoverMessages,
  SessionRecoveryError,
  type SessionEvent,
} from "../sessions/zh/s04-sessions/session-types.js";
import { runSessionAgentLoop } from "../sessions/zh/s04-sessions/main.js";

const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "s04-sessions-"));
  roots.push(root);
  return root;
}

function event(
  sessionId: string,
  sequence: number,
  overrides: object = {},
): SessionEvent {
  return {
    sessionId,
    timestamp: `2026-08-18T00:00:0${sequence}.000Z`,
    type: "status",
    status: `step-${sequence}`,
    ...overrides,
  } as SessionEvent;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("S04 JSONL session store", () => {
  it("appends and replays events in order under the caller-provided root", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    const first = event("lesson-1", 1);
    const second = event("lesson-1", 2, { type: "error", message: "temporary" });

    await store.append(first);
    await store.append(second);

    await expect(store.read("lesson-1")).resolves.toEqual([first, second]);
    await expect(readFile(join(root, "lesson-1.jsonl"), "utf8")).resolves.toBe(
      `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`,
    );
  });

  it("lists sessions with event counts and the last event timestamp", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);

    await store.append(event("older", 1));
    await store.append(event("newer", 1));
    await store.append(event("newer", 2));

    await expect(store.list()).resolves.toEqual([
      {
        sessionId: "newer",
        eventCount: 2,
        lastEventAt: "2026-08-18T00:00:02.000Z",
      },
      {
        sessionId: "older",
        eventCount: 1,
        lastEventAt: "2026-08-18T00:00:01.000Z",
      },
    ]);
  });

  it("recovers valid events and messages before an incomplete final line", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    const first: SessionEvent = {
      sessionId: "crashed",
      timestamp: "2026-08-18T00:00:01.000Z",
      type: "user-message",
      message: { role: "user", content: "继续" },
    };
    const second: SessionEvent = {
      sessionId: "crashed",
      timestamp: "2026-08-18T00:00:02.000Z",
      type: "assistant-message",
      message: { role: "assistant", content: "好的" },
    };
    await writeFile(
      join(root, "crashed.jsonl"),
      `${JSON.stringify(first)}\n${JSON.stringify(second)}\n{"sessionId":"crashed","type":"assistant-message"`,
    );

    await expect(store.recover("crashed")).resolves.toEqual({
      sessionId: "crashed",
      events: [first, second],
      messages: [first.message, second.message],
      truncated: true,
    });
    await expect(store.list()).resolves.toEqual([
      {
        sessionId: "crashed",
        eventCount: 2,
        lastEventAt: "2026-08-18T00:00:02.000Z",
      },
    ]);
  });

  it("does not hide malformed complete lines before the final line", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    await writeFile(
      join(root, "broken.jsonl"),
      `${JSON.stringify(event("broken", 1))}\nnot-json\n${JSON.stringify(event("broken", 3))}\n`,
    );

    await expect(store.recover("broken")).rejects.toThrow(/line 2/);
  });

  it("rejects complete JSON objects with an invalid event payload", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    await writeFile(
      join(root, "invalid-payload.jsonl"),
      `${JSON.stringify({
        sessionId: "invalid-payload",
        timestamp: "2026-08-18T00:00:01.000Z",
        type: "assistant-message",
      })}\n`,
    );

    await expect(store.recover("invalid-payload")).rejects.toThrow(/line 1/);
  });

  it("rejects an orphan tool result with a typed recovery error", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    const orphan: SessionEvent = {
      sessionId: "orphan-result",
      timestamp: "2026-08-18T00:00:01.000Z",
      type: "tool-result",
      toolCallId: "missing-call",
      result: "unexpected",
    };
    await writeFile(join(root, "orphan-result.jsonl"), `${JSON.stringify(orphan)}\n`);

    await expect(store.recover("orphan-result")).rejects.toMatchObject({
      name: "SessionRecoveryError",
      code: "invalid-history",
      eventIndex: 0,
      sessionId: "orphan-result",
    });
    await expect(store.recover("orphan-result")).rejects.toBeInstanceOf(
      SessionRecoveryError,
    );
  });

  it("serializes concurrent appends without interleaving lines", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    const events = Array.from({ length: 20 }, (_, index) => event("parallel", index));

    await Promise.all(events.map((entry) => store.append(entry)));

    const persisted = await store.read("parallel");
    expect(persisted).toHaveLength(events.length);
    expect(persisted).toEqual(events);
  });

  it("serializes appends from independent stores targeting the same session", async () => {
    const root = await makeRoot();
    const firstStore = new JsonlSessionStore(root);
    const secondStore = new JsonlSessionStore(root);
    const events = Array.from({ length: 40 }, (_, index) =>
      event("shared-lock", index, { status: `event-${index}-${"x".repeat(512)}` }),
    );

    await Promise.all(
      events.map((entry, index) =>
        index % 2 === 0 ? firstStore.append(entry) : secondStore.append(entry),
      ),
    );

    await expect(firstStore.read("shared-lock")).resolves.toEqual(events);
  });

  it("returns empty results for a missing session", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);

    await expect(store.read("missing")).resolves.toEqual([]);
    await expect(store.recover("missing")).resolves.toEqual({
      sessionId: "missing",
      events: [],
      messages: [],
      truncated: false,
    });
    await expect(store.list()).resolves.toEqual([]);
  });
});

class ScriptedProvider implements ModelProvider {
  public readonly requests: ModelRequest[] = [];

  public constructor(private readonly responses: StreamEvent[][]) {}

  public async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone(request));
    yield* this.responses[this.requests.length - 1] ?? [];
  }
}

class FailingProvider implements ModelProvider {
  public async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    void request;
    yield* [] as StreamEvent[];
    throw new Error("provider unavailable");
  }
}

describe("S04 session loop", () => {
  it("persists history events and resumes from recovered model messages", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    const provider = new ScriptedProvider([
      [
        { type: "status", status: "thinking" },
        { type: "text-delta", text: "第一轮" },
        { type: "done", reason: "stop" },
      ],
    ]);

    await runSessionAgentLoop(
      provider,
      "resume-me",
      [{ role: "user", content: "你好" }],
      {
        store,
      },
    );

    const recovered = await store.recover("resume-me");
    expect(recovered.messages).toEqual([
      { role: "user", content: "你好" },
      { role: "assistant", content: "第一轮" },
    ]);
    expect(recovered.events.map(({ type }) => type)).toEqual([
      "user-message",
      "status",
      "assistant-message",
    ]);

    const resumeProvider = new ScriptedProvider([
      [
        { type: "text-delta", text: "第二轮" },
        { type: "done", reason: "stop" },
      ],
    ]);
    await runSessionAgentLoop(resumeProvider, "resume-me", [], {
      store,
      resume: true,
    });

    expect(resumeProvider.requests[0]?.messages).toEqual(recovered.messages);
    await expect(store.recover("resume-me")).resolves.toMatchObject({
      messages: [
        { role: "user", content: "你好" },
        { role: "assistant", content: "第一轮" },
        { role: "assistant", content: "第二轮" },
      ],
    });
  });

  it("rebuilds only model messages from mixed event history", () => {
    const events: SessionEvent[] = [
      event("mixed", 1, {
        type: "user-message",
        message: { role: "user", content: "调用工具" },
      }),
      event("mixed", 2, {
        type: "tool-call",
        toolCall: { id: "call-1", name: "clock", arguments: "{}" },
      }),
      event("mixed", 3, {
        type: "assistant-message",
        message: {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call-1", name: "clock", arguments: "{}" }],
        },
      }),
      event("mixed", 4, {
        type: "tool-result",
        toolCallId: "call-1",
        result: "12:00",
      }),
      event("mixed", 5, {
        type: "error",
        message: "ignored by model history",
      }),
    ];

    expect(recoverMessages(events)).toEqual([
      { role: "user", content: "调用工具" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call-1", name: "clock", arguments: "{}" }],
      },
      { role: "tool", toolCallId: "call-1", content: "12:00" },
    ]);
  });

  it("persists assistant tool calls before their results", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    const provider = new ScriptedProvider([
      [
        {
          type: "tool-call",
          id: "call-1",
          name: "calculator",
          arguments: '{"expression":"2 + 2"}',
        },
        { type: "done", reason: "tool_calls" },
      ],
      [
        { type: "text-delta", text: "4" },
        { type: "done", reason: "stop" },
      ],
    ]);

    await runSessionAgentLoop(
      provider,
      "tool-history",
      [{ role: "user", content: "算一下" }],
      {
        store,
      },
    );

    const recovered = await store.recover("tool-history");
    expect(recovered.events.map(({ type }) => type)).toEqual([
      "user-message",
      "tool-call",
      "assistant-message",
      "tool-result",
      "assistant-message",
    ]);
    expect(recovered.messages).toEqual([
      { role: "user", content: "算一下" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "call-1", name: "calculator", arguments: '{"expression":"2 + 2"}' },
        ],
      },
      { role: "tool", toolCallId: "call-1", content: "4" },
      { role: "assistant", content: "4" },
    ]);
  });

  it("persists a tool-call turn correctly when the provider omits done", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);
    const provider = new ScriptedProvider([
      [
        {
          type: "tool-call",
          id: "call-no-done",
          name: "calculator",
          arguments: '{"expression":"2 + 2"}',
        },
      ],
      [
        { type: "text-delta", text: "4" },
        { type: "done", reason: "stop" },
      ],
    ]);

    await runSessionAgentLoop(
      provider,
      "no-done-history",
      [{ role: "user", content: "算一下" }],
      { store },
    );

    const recovered = await store.recover("no-done-history");
    expect(recovered.events.map(({ type }) => type)).toEqual([
      "user-message",
      "tool-call",
      "assistant-message",
      "tool-result",
      "assistant-message",
    ]);
    expect(recovered.messages).toEqual([
      { role: "user", content: "算一下" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-no-done",
            name: "calculator",
            arguments: '{"expression":"2 + 2"}',
          },
        ],
      },
      { role: "tool", toolCallId: "call-no-done", content: "4" },
      { role: "assistant", content: "4" },
    ]);
  });

  it("persists provider failures as error events", async () => {
    const root = await makeRoot();
    const store = new JsonlSessionStore(root);

    await expect(
      runSessionAgentLoop(
        new FailingProvider(),
        "error-history",
        [{ role: "user", content: "继续" }],
        {
          store,
        },
      ),
    ).rejects.toThrow("provider unavailable");
    await expect(store.recover("error-history")).resolves.toMatchObject({
      events: [
        { type: "user-message" },
        { type: "error", message: "provider unavailable" },
      ],
    });
  });

  it("does not create an unhandled rejection when an append fails", async () => {
    const root = await makeRoot();
    const blockedRoot = join(root, "not-a-directory");
    await writeFile(blockedRoot, "file");
    const store = new JsonlSessionStore(blockedRoot);
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", listener);

    try {
      await expect(store.append(event("failed", 1))).rejects.toThrow();
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      process.off("unhandledRejection", listener);
    }

    expect(unhandled).toEqual([]);
  });
});
