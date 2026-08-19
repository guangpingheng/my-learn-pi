import { pathToFileURL } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type {
  AssistantMessage,
  Message,
  ToolCall,
} from "../../../src/protocol/messages.js";
import { runToolAgentLoop, type ToolLoopOptions } from "../s03-tool-use/main.js";
import type { SessionStore } from "./jsonl-session-store.js";
import type { SessionEvent } from "./session-types.js";

export interface SessionLoopOptions extends Omit<ToolLoopOptions, "onEvent"> {
  store: SessionStore;
  resume?: boolean;
  onEvent?: ToolLoopOptions["onEvent"];
}

function now(): string {
  return new Date().toISOString();
}

function messageEvent(sessionId: string, message: Message): SessionEvent | undefined {
  if (message.role === "user") {
    return { sessionId, timestamp: now(), type: "user-message", message };
  }
  if (message.role === "assistant") {
    return { sessionId, timestamp: now(), type: "assistant-message", message };
  }
  return undefined;
}

export async function runSessionAgentLoop(
  provider: ModelProvider,
  sessionId: string,
  initialMessages: Message[],
  options: SessionLoopOptions,
) {
  const recovered = options.resume ? await options.store.recover(sessionId) : undefined;
  const messages =
    recovered && recovered.messages.length > 0 ? recovered.messages : initialMessages;
  if (!recovered || recovered.events.length === 0) {
    for (const message of messages) {
      const event = messageEvent(sessionId, message);
      if (event) {
        await options.store.append(event);
      }
    }
  }

  let errorWasPersisted = false;
  let assistantContent = "";
  let assistantToolCalls: ToolCall[] = [];
  let persistedAssistantCount = 0;
  const persistAssistantTurn = async (): Promise<void> => {
    if (!assistantContent && assistantToolCalls.length === 0) {
      return;
    }
    const assistantMessage: AssistantMessage = {
      role: "assistant",
      content: assistantContent,
      ...(assistantToolCalls.length > 0 ? { toolCalls: assistantToolCalls } : {}),
    };
    await options.store.append({
      sessionId,
      timestamp: now(),
      type: "assistant-message",
      message: assistantMessage,
    });
    persistedAssistantCount += 1;
    assistantContent = "";
    assistantToolCalls = [];
  };
  const result = await (async () => {
    try {
      return await runToolAgentLoop(provider, messages, {
        ...options,
        onEvent: async (event) => {
          let sessionEvent: SessionEvent | undefined;
          if (event.type === "tool-call") {
            const toolCall: ToolCall = {
              id: event.id,
              name: event.name,
              arguments: event.arguments,
            };
            assistantToolCalls.push(toolCall);
            sessionEvent = {
              sessionId,
              timestamp: now(),
              type: "tool-call",
              toolCall,
            };
          } else if (event.type === "tool-result") {
            await persistAssistantTurn();
            sessionEvent = {
              sessionId,
              timestamp: now(),
              type: "tool-result",
              toolCallId: event.id,
              result: event.result,
              ...(event.isError ? { isError: true } : {}),
            };
          } else if (event.type === "status") {
            sessionEvent = {
              sessionId,
              timestamp: now(),
              type: "status",
              status: event.status,
            };
          } else if (event.type === "text-delta") {
            assistantContent += event.text;
          } else if (event.type === "error") {
            sessionEvent = {
              sessionId,
              timestamp: now(),
              type: "error",
              message: event.message,
              ...(event.retryable === undefined ? {} : { retryable: event.retryable }),
            };
            errorWasPersisted = true;
          } else if (event.type === "done") {
            await persistAssistantTurn();
          }
          if (sessionEvent) {
            await options.store.append(sessionEvent);
          }
          await options.onEvent?.(event);
        },
      });
    } catch (error) {
      if (!errorWasPersisted) {
        await options.store.append({
          sessionId,
          timestamp: now(),
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }
  })();

  const firstNewMessage = messages.length;
  for (const message of result.messages.slice(firstNewMessage)) {
    if (message.role === "assistant" && persistedAssistantCount > 0) {
      persistedAssistantCount -= 1;
      continue;
    }
    const event = messageEvent(sessionId, message);
    if (event) {
      await options.store.append(event);
    }
  }
  return result;
}

function printUsage(): void {
  console.log(`S04 Sessions

用法:
  npm run s04 -- --help

本章展示如何把 Agent 历史追加为 JSONL 事件，并从最后一个完整事件恢复。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    const root = await mkdtemp(join(tmpdir(), "my-learn-pi-s04-demo-"));
    try {
      const { JsonlSessionStore } = await import("./jsonl-session-store.js");
      const store = new JsonlSessionStore(root);
      await store.append({
        sessionId: "demo",
        timestamp: now(),
        type: "user-message",
        message: { role: "user", content: "S04 deterministic example" },
      });
      const recovered = await store.recover("demo");
      console.log(`S04 deterministic example: ${recovered.messages.length} message(s)`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}
