import { describe, expect, it } from "vitest";

import type { Message } from "../src/protocol/messages.js";
import {
  ContextBudgetError,
  ContextManager,
} from "../sessions/zh/s05-context-management/context-manager.js";
import { estimateTokens } from "../sessions/zh/s05-context-management/token-estimator.js";

const system: Message = {
  role: "system",
  content: "你是一个可靠的学习助手。",
};

const oldUser: Message = {
  role: "user",
  content: "读取当前时间。",
};

const oldAssistant: Message = {
  role: "assistant",
  content: "我来调用工具。",
  toolCalls: [
    {
      id: "call-old",
      name: "clock",
      arguments: "{}",
    },
  ],
};

const oldTool: Message = {
  role: "tool",
  toolCallId: "call-old",
  content: "12:00",
};

const newestUser: Message = {
  role: "user",
  content: "请解释结果。",
};

describe("S05 context budgeting", () => {
  it("estimates the same messages deterministically", () => {
    const messages = [system, oldUser, oldAssistant, oldTool, newestUser];

    expect(estimateTokens(messages)).toBe(estimateTokens(messages));
    expect(estimateTokens(messages)).toBeGreaterThan(0);
  });

  it("leaves a history within budget unchanged", async () => {
    const messages = [system, oldUser, oldAssistant, oldTool, newestUser];
    const manager = new ContextManager();

    await expect(manager.prepare(messages, estimateTokens(messages))).resolves.toEqual({
      messages,
      estimatedTokens: estimateTokens(messages),
      compacted: false,
      removedMessageIds: [],
    });
  });

  it("removes the oldest complete assistant and tool exchange as a pair", async () => {
    const messages = [system, oldUser, oldAssistant, oldTool, newestUser];
    const budget = estimateTokens([system, oldUser, newestUser]);
    const manager = new ContextManager();

    await expect(manager.prepare(messages, budget)).resolves.toEqual({
      messages: [system, oldUser, newestUser],
      estimatedTokens: budget,
      compacted: true,
      removedMessageIds: ["call-old"],
    });
  });

  it("adds a provider-independent summary system message when configured", async () => {
    const messages = [system, oldUser, oldAssistant, oldTool, newestUser];
    const summary = "历史中已读取时间，工具返回 12:00。";
    const manager = new ContextManager({
      summarizer: async (removedMessages) => {
        expect(removedMessages).toEqual([oldAssistant, oldTool]);
        return summary;
      },
    });
    const expectedMessages = [
      system,
      { role: "system", content: summary } satisfies Message,
      oldUser,
      newestUser,
    ];

    await expect(
      manager.prepare(messages, estimateTokens(expectedMessages)),
    ).resolves.toEqual({
      messages: expectedMessages,
      estimatedTokens: estimateTokens(expectedMessages),
      compacted: true,
      removedMessageIds: ["call-old"],
    });
  });

  it("rejects a system prompt that cannot fit in the budget", async () => {
    const manager = new ContextManager();
    const impossibleSystem: Message = {
      role: "system",
      content: "系统约束".repeat(100),
    };

    await expect(
      manager.prepare([impossibleSystem, newestUser], 1),
    ).rejects.toBeInstanceOf(ContextBudgetError);
    await expect(
      manager.prepare([impossibleSystem, newestUser], 1),
    ).rejects.toMatchObject({
      code: "context-budget-exceeded",
      reason: "system-prompt-too-large",
    });
  });
});
