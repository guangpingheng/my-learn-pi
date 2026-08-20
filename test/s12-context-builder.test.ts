import { describe, expect, it } from "vitest";

import { CompactionManager } from "../src/pi-runtime/context/compaction.js";
import { buildContextEntries } from "../src/pi-runtime/session/context-builder.js";
import { SessionManager } from "../src/pi-runtime/session/session-manager.js";

const now = () => "2026-08-20T00:00:00.000Z";
const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(text: string, timestamp = 1) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "fixture",
    provider: "fixture",
    model: "fixture-model",
    usage,
    stopReason: "stop" as const,
    timestamp,
  };
}

describe("Pi session context construction", () => {
  it("excludes custom state while retaining custom messages and tool pairs", () => {
    const session = SessionManager.inMemory("/fixture/project", { now });
    session.appendMessage({ role: "user", content: "question", timestamp: 1 });
    session.appendMessage({
      role: "assistant",
      content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }],
      api: "fixture",
      provider: "fixture",
      model: "fixture-model",
      usage,
      stopReason: "toolUse",
      timestamp: 2,
    });
    session.appendMessage({
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "text", text: "result" }],
      isError: false,
      timestamp: 3,
    });
    session.appendCustomEntry("state", { hidden: true });
    session.appendCustomMessageEntry("extension", "visible context", true);

    const context = session.buildSessionContext();
    expect(context.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "custom",
    ]);
    expect(context.messages).not.toContainEqual(
      expect.objectContaining({ hidden: true }),
    );
    expect(session.buildContextEntries().map((entry) => entry.type)).not.toContain(
      "custom",
    );
  });

  it("creates compaction checkpoints with retained tails and resumes deterministically", async () => {
    const session = SessionManager.inMemory("/fixture/project", { now });
    const first = session.appendMessage({ role: "user", content: "old", timestamp: 1 });
    session.appendMessage(assistant("old answer", 2));
    const kept = session.appendMessage({ role: "user", content: "kept", timestamp: 3 });
    session.appendMessage(assistant("kept answer", 4));

    const compaction = await new CompactionManager(session).compact(
      {
        summary: "Earlier discussion summarized",
        firstKeptEntryId: kept,
        tokensBefore: 100,
        retainedTail: [userMessage("tail", 5), assistant("tail answer", 6)],
      },
      { id: "compact-1", timestamp: now() },
    );
    expect(compaction.firstKeptEntryId).toBe(kept);
    expect(compaction.retainedTail?.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);

    session.appendMessage(userMessage("latest", 7));
    expect(session.buildContextEntries().map((entry) => entry.type)).toEqual([
      "compaction",
      "message",
    ]);
    expect(session.buildSessionContext().messages).toEqual([
      expect.objectContaining({
        role: "compactionSummary",
        summary: compaction.summary,
      }),
      userMessage("tail", 5),
      assistant("tail answer", 6),
      userMessage("latest", 7),
    ]);
    expect(first).not.toBe(session.getLeafId());
    expect(
      SessionManager.inMemory("/fixture/project", { now }).buildSessionContext(),
    ).toEqual({
      messages: [],
      model: undefined,
      thinkingLevel: undefined,
    });
  });

  it("keeps a tool call when compaction starts at its result", () => {
    const session = SessionManager.inMemory("/fixture/project", { now });
    const call = session.appendMessage({
      role: "assistant",
      content: [{ type: "toolCall", id: "call-2", name: "read", arguments: {} }],
      api: "fixture",
      provider: "fixture",
      model: "fixture-model",
      usage,
      stopReason: "toolUse",
      timestamp: 1,
    });
    const result = session.appendMessage({
      role: "toolResult",
      toolCallId: "call-2",
      toolName: "read",
      content: [{ type: "text", text: "result" }],
      isError: false,
      timestamp: 2,
    });
    session.appendCompaction({
      summary: "tool work",
      firstKeptEntryId: result,
      tokensBefore: 10,
    });

    const messages = session.buildSessionContext().messages;
    expect(messages.map((message) => message.role)).toEqual([
      "compactionSummary",
      "assistant",
      "toolResult",
    ]);
    expect(call).not.toBe(session.getLeafId());
  });

  it("rejects missing and off-branch compaction checkpoints", () => {
    const session = SessionManager.inMemory("/fixture/project", { now });
    const root = session.appendMessage(userMessage("root", 1));
    const firstBranch = session.appendMessage(userMessage("first", 2));
    session.branch(root);
    session.appendMessage(userMessage("second", 3));

    expect(() =>
      session.appendCompaction({
        summary: "missing",
        firstKeptEntryId: "missing",
        tokensBefore: 1,
      }),
    ).toThrow(/firstKeptEntryId.*active branch|checkpoint/i);
    expect(() =>
      session.appendCompaction({
        summary: "off branch",
        firstKeptEntryId: firstBranch,
        tokensBefore: 1,
      }),
    ).toThrow(/firstKeptEntryId.*active branch|checkpoint/i);

    const invalidCheckpoint = {
      type: "compaction" as const,
      id: "invalid-checkpoint",
      parentId: session.getLeafId(),
      timestamp: "2026-08-20T00:00:04.000Z",
      summary: "invalid",
      firstKeptEntryId: "missing",
      tokensBefore: 1,
    };
    expect(() =>
      buildContextEntries(
        [...session.getEntries(), invalidCheckpoint],
        invalidCheckpoint.id,
      ),
    ).toThrow(/firstKeptEntryId.*active branch|checkpoint/i);
  });

  it("returns the latest model and thinking settings from the active branch", () => {
    const session = SessionManager.inMemory("/fixture/project", { now });
    session.appendModelChange("fixture", "model-a");
    session.appendThinkingLevelChange("high");
    session.appendModelChange("fixture", "model-b");

    expect(session.buildSessionContext()).toMatchObject({
      model: { provider: "fixture", modelId: "model-b" },
      thinkingLevel: "high",
    });
  });

  it("keeps abandoned branch summaries in the new branch context", () => {
    const session = SessionManager.inMemory("/fixture/project", { now });
    const root = session.appendMessage(userMessage("root", 1));
    const abandoned = session.appendMessage(userMessage("abandoned", 2));
    const summary = session.branchWithSummary(root, "Abandoned work summary", {
      source: abandoned,
    });
    session.appendMessage(userMessage("new direction", 3));

    expect(session.getEntry(summary)).toMatchObject({
      type: "branch_summary",
      parentId: root,
      fromId: abandoned,
    });
    expect(session.buildSessionContext().messages).toContainEqual(
      expect.objectContaining({
        role: "branchSummary",
        summary: "Abandoned work summary",
      }),
    );
  });
});

function userMessage(content: string, timestamp: number) {
  return { role: "user" as const, content, timestamp };
}
