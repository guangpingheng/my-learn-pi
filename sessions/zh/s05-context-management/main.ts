import { pathToFileURL } from "node:url";

import type { Message } from "../../../src/protocol/messages.js";
import { ContextManager } from "./context-manager.js";
import { estimateTokens } from "./token-estimator.js";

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
  toolCalls: [{ id: "call-old", name: "clock", arguments: "{}" }],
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

function hasMatchingToolResults(messages: Message[]): boolean {
  const toolIds = new Set(
    messages.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    ),
  );
  return messages.every(
    (message) =>
      message.role !== "assistant" ||
      message.toolCalls?.every((toolCall) => toolIds.has(toolCall.id)) !== false,
  );
}

export async function runContextExample(): Promise<void> {
  const summary = "历史中已读取时间，工具返回 12:00。";
  const expectedMessages: Message[] = [
    system,
    { role: "system", content: summary },
    oldUser,
    newestUser,
  ];
  const manager = new ContextManager({
    summarizer: async () => summary,
  });
  const result = await manager.prepare(
    [system, oldUser, oldAssistant, oldTool, newestUser],
    estimateTokens(expectedMessages),
  );

  if (!hasMatchingToolResults(result.messages)) {
    throw new Error("Compaction left an assistant tool call without a tool result");
  }

  console.log(
    `原始估算: ${estimateTokens([system, oldUser, oldAssistant, oldTool, newestUser])}`,
  );
  console.log(`压缩后估算: ${result.estimatedTokens}`);
  console.log(`是否压缩: ${result.compacted ? "是" : "否"}`);
  console.log(`移除的 exchange: ${result.removedMessageIds.join(", ") || "无"}`);
  console.log(`保留消息数: ${result.messages.length}`);
}

function printUsage(): void {
  console.log(`S05 Context Management

用法:
  npm run s05 -- --help
  npm run s05

本章展示确定性的 token 估算、保留 system 与最新 user 的上下文压缩，
以及如何成对移除 assistant tool call 和对应的 tool result。
--help 不读取 API Key，也不会发起网络请求。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    runContextExample().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  }
}
