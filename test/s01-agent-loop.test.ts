import { describe, expect, it } from "vitest";

import type { StreamEvent } from "../src/protocol/events.js";
import type { ModelProvider, ModelRequest } from "../src/llm/provider.js";
import type { Message, ToolCall } from "../src/protocol/messages.js";
import { runAgentLoop } from "../sessions/zh/s01-agent-loop/main.js";

class ScriptedProvider implements ModelProvider {
  public readonly requests: Message[][] = [];

  public constructor(private readonly responses: StreamEvent[][]) {}

  public async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone(request.messages));
    const response =
      this.responses[Math.min(this.requests.length - 1, this.responses.length - 1)];

    if (!response) {
      return;
    }

    for (const event of response) {
      yield event;
    }
  }
}

describe("S01 agent loop", () => {
  it("appends a text response and forwards events in order", async () => {
    const initialMessages: Message[] = [{ role: "user", content: "你好" }];
    const provider = new ScriptedProvider([
      [
        { type: "text-delta", text: "你好！" },
        { type: "text-delta", text: "有什么可以帮你？" },
        { type: "done", reason: "stop" },
      ],
    ]);
    const events: StreamEvent[] = [];

    const result = await runAgentLoop(provider, initialMessages, {
      onEvent: (event) => events.push(event),
    });

    expect(result).toEqual({
      messages: [
        { role: "user", content: "你好" },
        { role: "assistant", content: "你好！有什么可以帮你？" },
      ],
      turns: 1,
      stopReason: "stop",
    });
    expect(events).toEqual([
      { type: "text-delta", text: "你好！" },
      { type: "text-delta", text: "有什么可以帮你？" },
      { type: "done", reason: "stop" },
    ]);
    expect(provider.requests).toEqual([initialMessages]);
  });

  it("stops consuming the provider after a terminal done event", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "done", reason: "stop" },
        { type: "text-delta", text: "这段不应被消费" },
      ],
    ]);
    const events: StreamEvent[] = [];

    const result = await runAgentLoop(provider, [{ role: "user", content: "结束" }], {
      onEvent: (event) => events.push(event),
    });

    expect(result).toEqual({
      messages: [{ role: "user", content: "结束" }],
      turns: 1,
      stopReason: "stop",
    });
    expect(events).toEqual([{ type: "done", reason: "stop" }]);
  });

  it("handles a tool call through the callback and continues with its result", async () => {
    const initialMessages: Message[] = [{ role: "user", content: "算一下" }];
    const toolCall: ToolCall = {
      id: "call-1",
      name: "calculator",
      arguments: '{"expression":"2 + 2"}',
    };
    const provider = new ScriptedProvider([
      [
        { type: "tool-call", ...toolCall },
        { type: "done", reason: "tool-call" },
      ],
      [
        { type: "text-delta", text: "答案是 4" },
        { type: "done", reason: "stop" },
      ],
    ]);
    const events: StreamEvent[] = [];
    const handledCalls: ToolCall[] = [];

    const result = await runAgentLoop(provider, initialMessages, {
      onEvent: (event) => events.push(event),
      onToolCall: (call) => {
        handledCalls.push(call);
        return "4";
      },
    });

    expect(handledCalls).toEqual([toolCall]);
    expect(result).toEqual({
      messages: [
        { role: "user", content: "算一下" },
        { role: "assistant", content: "", toolCalls: [toolCall] },
        { role: "tool", toolCallId: "call-1", content: "4" },
        { role: "assistant", content: "答案是 4" },
      ],
      turns: 2,
      stopReason: "stop",
    });
    expect(events).toEqual([
      { type: "tool-call", ...toolCall },
      { type: "done", reason: "tool-call" },
      { type: "text-delta", text: "答案是 4" },
      { type: "done", reason: "stop" },
    ]);
    expect(provider.requests).toEqual([
      initialMessages,
      [
        ...initialMessages,
        { role: "assistant", content: "", toolCalls: [toolCall] },
        { role: "tool", toolCallId: "call-1", content: "4" },
      ],
    ]);
  });

  it("does not invoke later tool callbacks after cancellation", async () => {
    const controller = new AbortController();
    const firstToolCall: ToolCall = {
      id: "call-1",
      name: "first",
      arguments: "{}",
    };
    const secondToolCall: ToolCall = {
      id: "call-2",
      name: "second",
      arguments: "{}",
    };
    const provider = new ScriptedProvider([
      [
        { type: "tool-call", ...firstToolCall },
        { type: "tool-call", ...secondToolCall },
        { type: "done", reason: "tool-call" },
      ],
    ]);
    const handledCalls: ToolCall[] = [];

    const result = await runAgentLoop(
      provider,
      [{ role: "user", content: "执行两个工具" }],
      {
        signal: controller.signal,
        onToolCall: (toolCall) => {
          handledCalls.push(toolCall);
          controller.abort();
          return "完成";
        },
      },
    );

    expect(handledCalls).toEqual([firstToolCall]);
    expect(result).toEqual({
      messages: [
        { role: "user", content: "执行两个工具" },
        {
          role: "assistant",
          content: "",
          toolCalls: [firstToolCall, secondToolCall],
        },
        { role: "tool", toolCallId: "call-1", content: "完成" },
      ],
      turns: 1,
      stopReason: "aborted",
    });
  });

  it("stops with max-turns when the model never reaches a terminal reason", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "text-delta", text: "继续" },
        { type: "done", reason: "continue" },
      ],
    ]);

    const result = await runAgentLoop(provider, [{ role: "user", content: "开始" }], {
      maxTurns: 2,
    });

    expect(result).toEqual({
      messages: [
        { role: "user", content: "开始" },
        { role: "assistant", content: "继续" },
        { role: "assistant", content: "继续" },
      ],
      turns: 2,
      stopReason: "max-turns",
    });
  });

  it("returns stream-ended when the provider ends without a done event", async () => {
    const provider = new ScriptedProvider([[{ type: "text-delta", text: "流结束了" }]]);

    const result = await runAgentLoop(provider, [{ role: "user", content: "继续" }]);

    expect(result).toEqual({
      messages: [
        { role: "user", content: "继续" },
        { role: "assistant", content: "流结束了" },
      ],
      turns: 1,
      stopReason: "stream-ended",
    });
  });

  it("rejects an invalid maxTurns value", async () => {
    const provider = new ScriptedProvider([]);

    await expect(
      runAgentLoop(provider, [{ role: "user", content: "开始" }], { maxTurns: 0 }),
    ).rejects.toThrow("maxTurns must be a positive integer");
  });

  it("stops after cancellation and keeps the partial assistant message", async () => {
    const controller = new AbortController();
    const provider = new ScriptedProvider([
      [
        { type: "text-delta", text: "已经收到" },
        { type: "text-delta", text: "这段不会被消费" },
        { type: "done", reason: "stop" },
      ],
    ]);
    const events: StreamEvent[] = [];

    const result = await runAgentLoop(
      provider,
      [{ role: "user", content: "取消这个请求" }],
      {
        signal: controller.signal,
        onEvent: (event) => {
          events.push(event);
          controller.abort();
        },
      },
    );

    expect(result).toEqual({
      messages: [
        { role: "user", content: "取消这个请求" },
        { role: "assistant", content: "已经收到" },
      ],
      turns: 1,
      stopReason: "aborted",
    });
    expect(events).toEqual([{ type: "text-delta", text: "已经收到" }]);
  });
});
