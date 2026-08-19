import { pathToFileURL } from "node:url";

import type { StreamEvent } from "../../../src/protocol/events.js";
import type { ModelProvider } from "../../../src/llm/provider.js";
import type {
  AssistantMessage,
  Message,
  ToolCall,
  ToolMessage,
} from "../../../src/protocol/messages.js";

export interface LoopOptions {
  maxTurns?: number;
  onEvent?: (event: StreamEvent) => unknown | Promise<unknown>;
  onToolCall?: (
    toolCall: ToolCall,
  ) => string | ToolMessage | void | Promise<string | ToolMessage | void>;
  signal?: AbortSignal;
}

export interface LoopResult {
  messages: Message[];
  turns: number;
  stopReason: string;
}

const defaultMaxTurns = 10;

function isTerminalReason(reason: string | undefined): reason is string {
  return (
    reason !== undefined &&
    reason !== "tool-call" &&
    reason !== "tool_calls" &&
    reason !== "continue"
  );
}

function appendAssistantMessage(
  messages: Message[],
  content: string,
  toolCalls: ToolCall[],
): void {
  if (content || toolCalls.length > 0) {
    const assistantMessage: AssistantMessage = { role: "assistant", content };
    if (toolCalls.length > 0) {
      assistantMessage.toolCalls = toolCalls;
    }
    messages.push(assistantMessage);
  }
}

function appendToolMessage(
  messages: Message[],
  toolCall: ToolCall,
  result: string | ToolMessage | void,
): void {
  if (typeof result === "object" && result !== null) {
    messages.push(result);
    return;
  }

  messages.push({
    role: "tool",
    toolCallId: toolCall.id,
    content: result ?? "",
  });
}

export async function runAgentLoop(
  provider: ModelProvider,
  initialMessages: Message[],
  options: LoopOptions = {},
): Promise<LoopResult> {
  const messages = [...initialMessages];
  const maxTurns = options.maxTurns ?? defaultMaxTurns;
  if (!Number.isInteger(maxTurns) || maxTurns < 1) {
    throw new RangeError("maxTurns must be a positive integer");
  }
  let turns = 0;

  while (turns < maxTurns && !options.signal?.aborted) {
    turns += 1;
    let assistantContent = "";
    const toolCalls: ToolCall[] = [];
    let doneReason: string | undefined;

    try {
      for await (const event of provider.stream(
        { messages: [...messages] },
        options.signal,
      )) {
        if (options.signal?.aborted) {
          break;
        }

        await options.onEvent?.(event);

        if (event.type === "text-delta") {
          assistantContent += event.text;
        } else if (event.type === "tool-call") {
          toolCalls.push({
            id: event.id,
            name: event.name,
            arguments: event.arguments,
          });
        } else if (event.type === "done") {
          doneReason = event.reason;
          if (isTerminalReason(doneReason)) {
            break;
          }
        }

        if (options.signal?.aborted) {
          break;
        }
      }
    } catch (error) {
      if (!options.signal?.aborted) {
        throw error;
      }
    }

    appendAssistantMessage(messages, assistantContent, toolCalls);

    if (options.signal?.aborted) {
      return { messages, turns, stopReason: "aborted" };
    }

    if (toolCalls.length > 0 && !isTerminalReason(doneReason)) {
      if (!options.onToolCall) {
        return { messages, turns, stopReason: doneReason ?? "tool-call" };
      }

      for (const toolCall of toolCalls) {
        if (options.signal?.aborted) {
          break;
        }
        const result = await options.onToolCall(toolCall);
        appendToolMessage(messages, toolCall, result);
      }
      if (options.signal?.aborted) {
        return { messages, turns, stopReason: "aborted" };
      }
      continue;
    }

    if (isTerminalReason(doneReason)) {
      return { messages, turns, stopReason: doneReason };
    }

    if (doneReason === undefined) {
      return { messages, turns, stopReason: "stream-ended" };
    }
  }

  return {
    messages,
    turns,
    stopReason: options.signal?.aborted ? "aborted" : "max-turns",
  };
}

function printUsage(): void {
  console.log(`S01 Agent Loop

用法:
  npm run s01 -- --help

本章展示如何围绕 ModelProvider 的流式事件建立一个有界 Agent Loop。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    const provider: ModelProvider = {
      async *stream(): AsyncIterable<StreamEvent> {
        yield { type: "text-delta", text: "S01 deterministic example" };
        yield { type: "done", reason: "stop" };
      },
    };
    const result = await runAgentLoop(provider, [{ role: "user", content: "demo" }]);
    console.log(`${result.stopReason}: ${result.messages.at(-1)?.content ?? ""}`);
  }
}
