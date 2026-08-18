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

  it("removes more history when the first summary still exceeds the budget", async () => {
    const secondAssistant: Message = {
      role: "assistant",
      content: "我继续调用工具。",
      toolCalls: [{ id: "call-second", name: "clock", arguments: "{}" }],
    };
    const secondTool: Message = {
      role: "tool",
      toolCallId: "call-second",
      content: "12:01",
    };
    const secondUser: Message = {
      role: "user",
      content: "再读取一次。",
    };
    const summary = "历史工具结果已压缩。";
    const messages = [
      system,
      oldUser,
      oldAssistant,
      oldTool,
      secondUser,
      secondAssistant,
      secondTool,
      newestUser,
    ];
    const budget = estimateTokens([
      system,
      oldUser,
      secondUser,
      secondAssistant,
      secondTool,
      newestUser,
    ]);
    const manager = new ContextManager({
      summarizer: async () => summary,
    });

    await expect(manager.prepare(messages, budget)).resolves.toEqual({
      messages: [
        system,
        { role: "system", content: summary },
        oldUser,
        secondUser,
        newestUser,
      ],
      estimatedTokens: estimateTokens([
        system,
        { role: "system", content: summary },
        oldUser,
        secondUser,
        newestUser,
      ]),
      compacted: true,
      removedMessageIds: ["call-old", "call-second"],
    });
  });

  it("reports an incomplete tool group instead of protected overflow", async () => {
    const incompleteAssistant: Message = {
      role: "assistant",
      content: "工具结果尚未返回。",
      toolCalls: [{ id: "call-missing", name: "clock", arguments: "{}" }],
    };
    const messages = [system, incompleteAssistant, newestUser];

    await expect(
      new ContextManager().prepare(messages, estimateTokens([system, newestUser])),
    ).rejects.toMatchObject({
      code: "context-budget-exceeded",
      reason: "uncompactable-tool-group",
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
