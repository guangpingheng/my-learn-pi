import { describe, expect, it } from "vitest";

import {
  isAgentMessage,
  type AgentMessage,
  type Usage,
} from "../src/pi-runtime/protocol/messages.js";
import {
  createSessionHeader,
  isSessionEntry,
  type SessionEntry,
} from "../src/pi-runtime/protocol/entries.js";
import {
  isApplicationEvent,
  isStreamEvent,
  type ApplicationEvent,
  type StreamEvent,
} from "../src/pi-runtime/protocol/events.js";
import {
  compactionRetainedTailSession,
  malformedEntry,
  v1LinearSession,
  v2TreeSession,
  v3CustomSession,
} from "../src/pi-runtime/testing/fixtures.js";

const usage: Usage = {
  input: 10,
  output: 4,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 14,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const messages: AgentMessage[] = [
  { role: "user", content: [{ type: "text", text: "hello" }], timestamp: 1 },
  {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "reason" },
      { type: "text", text: "hi" },
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.txt" } },
    ],
    api: "test-api",
    provider: "test-provider",
    model: "test-model",
    usage,
    stopReason: "stop",
    timestamp: 2,
  },
  {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" }],
    details: { ok: true },
    isError: false,
    timestamp: 3,
  },
  {
    role: "bashExecution",
    command: "pwd",
    output: "/workspace",
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: 4,
  },
  {
    role: "custom",
    customType: "fixture",
    content: "extension context",
    display: true,
    details: { version: 1 },
    timestamp: 5,
  },
  {
    role: "branchSummary",
    summary: "alternate branch",
    fromId: "entry-1",
    timestamp: 6,
  },
  {
    role: "compactionSummary",
    summary: "earlier context",
    tokensBefore: 100,
    timestamp: 7,
  },
];

const sessionEntries: SessionEntry[] = [
  createSessionHeader("/workspace", {
    id: "session-1",
    timestamp: "2026-08-20T00:00:00.000Z",
  }),
  {
    type: "message",
    id: "entry-1",
    parentId: null,
    timestamp: "2026-08-20T00:00:01.000Z",
    message: messages[0]!,
  },
  {
    type: "compaction",
    id: "entry-2",
    parentId: "entry-1",
    timestamp: "2026-08-20T00:00:02.000Z",
    summary: "summary",
    firstKeptEntryId: "entry-1",
    tokensBefore: 42,
    retainedTail: [messages[0]!],
  },
  {
    type: "branch_summary",
    id: "entry-3",
    parentId: "entry-2",
    timestamp: "2026-08-20T00:00:03.000Z",
    fromId: "entry-1",
    summary: "branch",
  },
  {
    type: "model_change",
    id: "entry-4",
    parentId: "entry-3",
    timestamp: "2026-08-20T00:00:04.000Z",
    provider: "test-provider",
    modelId: "test-model",
  },
  {
    type: "thinking_level_change",
    id: "entry-5",
    parentId: "entry-4",
    timestamp: "2026-08-20T00:00:05.000Z",
    thinkingLevel: "high",
  },
  {
    type: "custom",
    id: "entry-6",
    parentId: "entry-5",
    timestamp: "2026-08-20T00:00:06.000Z",
    customType: "fixture",
    data: { enabled: true },
  },
  {
    type: "custom_message",
    id: "entry-7",
    parentId: "entry-6",
    timestamp: "2026-08-20T00:00:07.000Z",
    customType: "fixture",
    content: [{ type: "text", text: "injected" }],
    display: false,
  },
  {
    type: "label",
    id: "entry-8",
    parentId: "entry-7",
    timestamp: "2026-08-20T00:00:08.000Z",
    targetId: "entry-1",
    label: "checkpoint",
  },
];

const streamEvents: StreamEvent[] = [
  { type: "text-delta", text: "hello" },
  { type: "tool-call", id: "call-1", name: "read", arguments: "{}" },
  { type: "tool-result", id: "call-1", result: "ok", isError: false },
  { type: "usage", inputTokens: 10, outputTokens: 4 },
  { type: "status", status: "running" },
  {
    type: "retry",
    attempt: 1,
    maxAttempts: 2,
    delayMs: 10,
    errorKind: "network",
    message: "retry",
  },
  { type: "error", message: "failed", retryable: true },
  { type: "done", reason: "stop" },
];

const applicationEvents: ApplicationEvent[] = [
  { type: "approval-request", operation: "write:a.txt" },
  { type: "approval-result", operation: "write:a.txt", approved: true },
  { type: "tool-progress", message: "writing" },
  {
    type: "diff-summary",
    summary: "1 file changed",
    files: [{ path: "a.txt", status: "modified" }],
  },
  { type: "audit", operation: "write", outcome: "completed", requestId: "request-1" },
  { type: "final-result", summary: "complete" },
];

describe("Pi runtime protocol", () => {
  it("accepts every AgentMessage content and extension role", () => {
    expect(messages.every(isAgentMessage)).toBe(true);
  });

  it("accepts every versioned session entry discriminator and preserves tree links", () => {
    expect(sessionEntries.every(isSessionEntry)).toBe(true);
    expect(
      sessionEntries
        .slice(1)
        .map((entry) => (entry as Exclude<SessionEntry, { type: "session" }>).parentId),
    ).toEqual([
      null,
      "entry-1",
      "entry-2",
      "entry-3",
      "entry-4",
      "entry-5",
      "entry-6",
      "entry-7",
    ]);
  });

  it("requires explicit versions on session headers", () => {
    expect(
      isSessionEntry({
        type: "session",
        id: "legacy",
        timestamp: "now",
        cwd: "/workspace",
      }),
    ).toBe(false);
    expect(v1LinearSession[0]).toMatchObject({ type: "session", version: 1 });
    expect(v2TreeSession[0]).toMatchObject({ type: "session", version: 2 });
    expect(v3CustomSession[0]).toMatchObject({ type: "session", version: 3 });
  });

  it("creates deterministic version 3 headers from supplied options", () => {
    expect(
      createSessionHeader("/workspace", {
        id: "session-1",
        parentSession: "/sessions/parent.jsonl",
        timestamp: "2026-08-20T00:00:00.000Z",
      }),
    ).toEqual({
      type: "session",
      version: 3,
      id: "session-1",
      timestamp: "2026-08-20T00:00:00.000Z",
      cwd: "/workspace",
      parentSession: "/sessions/parent.jsonl",
    });
  });

  it("round-trips stream and application events through JSON", () => {
    for (const event of [...streamEvents, ...applicationEvents]) {
      const decoded: unknown = JSON.parse(JSON.stringify(event));
      expect(isStreamEvent(decoded) || isApplicationEvent(decoded)).toBe(true);
    }
    expect(isStreamEvent(applicationEvents[0])).toBe(false);
    expect(isApplicationEvent(streamEvents[0])).toBe(false);
  });

  it("rejects missing fields, unsupported discriminators, and inherited records", () => {
    expect(isAgentMessage({ role: "user" })).toBe(false);
    expect(isAgentMessage({ role: "system", content: "not supported" })).toBe(false);
    expect(
      isAgentMessage({
        role: "bashExecution",
        command: "pwd",
        output: "",
        cancelled: false,
        truncated: false,
        timestamp: 1,
      }),
    ).toBe(false);
    expect(
      isSessionEntry({ type: "unknown", id: "x", parentId: null, timestamp: "now" }),
    ).toBe(false);
    expect(
      isSessionEntry({
        type: "message",
        parentId: null,
        timestamp: "now",
        message: messages[0],
      }),
    ).toBe(false);
    expect(
      isSessionEntry({
        type: "message",
        id: "entry-1",
        timestamp: "now",
        message: messages[0],
      }),
    ).toBe(false);
    expect(
      isSessionEntry({
        type: "label",
        id: "label-1",
        parentId: null,
        timestamp: "now",
        targetId: "entry-1",
      }),
    ).toBe(false);
    expect(isSessionEntry(malformedEntry)).toBe(false);
    expect(isStreamEvent({ type: "text-delta" })).toBe(false);
    expect(isApplicationEvent({ type: "approval-request" })).toBe(false);

    const inherited = Object.create({
      role: "user",
      content: "inherited",
      timestamp: 1,
    }) as object;
    expect(isAgentMessage(inherited)).toBe(false);
  });

  it("does not use polluted prototype discriminators or required fields", () => {
    Object.defineProperties(Object.prototype, {
      role: { configurable: true, value: "user" },
      type: { configurable: true, value: "session" },
      version: { configurable: true, value: 3 },
    });
    try {
      expect(isAgentMessage({ content: "inherited", timestamp: 1 })).toBe(false);
      expect(
        isSessionEntry({ id: "session-1", timestamp: "now", cwd: "/workspace" }),
      ).toBe(false);
      expect(isStreamEvent({ text: "inherited" })).toBe(false);
      expect(isApplicationEvent({ operation: "inherited" })).toBe(false);
    } finally {
      Reflect.deleteProperty(Object.prototype, "role");
      Reflect.deleteProperty(Object.prototype, "type");
      Reflect.deleteProperty(Object.prototype, "version");
    }
  });

  it("exports deterministic migration and malformed-entry fixtures", () => {
    expect(
      v1LinearSession
        .slice(1)
        .every((entry) => !("id" in entry) && !("parentId" in entry)),
    ).toBe(true);
    expect(v2TreeSession.slice(1).every((entry) => isSessionEntry(entry))).toBe(true);
    expect(v3CustomSession.every((entry) => isSessionEntry(entry))).toBe(true);
    expect(v3CustomSession[1]).toMatchObject({
      type: "custom",
      customType: "fixture.custom",
    });
    expect(compactionRetainedTailSession.every((entry) => isSessionEntry(entry))).toBe(
      true,
    );
    expect(compactionRetainedTailSession[1]).toMatchObject({
      type: "compaction",
      firstKeptEntryId: "message-2",
      retainedTail: [{ role: "user", content: "retained", timestamp: 2 }],
    });
    expect(isSessionEntry(malformedEntry)).toBe(false);
  });
});
