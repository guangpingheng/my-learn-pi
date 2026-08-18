import { pathToFileURL } from "node:url";

import { loadEnv } from "../../../src/config/env.js";
import { OpenAICompatibleProvider } from "../../../src/llm/openai-compatible-provider.js";
import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import type {
  AssistantMessage,
  Message,
  ToolCall,
  ToolMessage,
} from "../../../src/protocol/messages.js";
import { ToolError } from "./tool-errors.js";
import { ToolRegistry } from "./tool-registry.js";
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
} from "./tool-registry.js";

interface CalculatorInput {
  expression: string;
}

interface WeatherInput {
  city: string;
}

interface WeatherResult {
  city: string;
  condition: string;
  temperatureC: number;
}

class ArithmeticParser {
  private index = 0;

  public constructor(private readonly input: string) {}

  public parse(): number {
    const value = this.parseExpression();
    this.skipWhitespace();
    if (this.index !== this.input.length) {
      throw new Error(`unexpected token at position ${this.index}`);
    }
    if (!Number.isFinite(value)) {
      throw new Error("result is not finite");
    }
    return value;
  }

  private parseExpression(): number {
    let value = this.parseTerm();
    while (true) {
      this.skipWhitespace();
      const operator = this.input[this.index];
      if (operator !== "+" && operator !== "-") {
        return value;
      }
      this.index += 1;
      const right = this.parseTerm();
      value = operator === "+" ? value + right : value - right;
    }
  }

  private parseTerm(): number {
    let value = this.parseFactor();
    while (true) {
      this.skipWhitespace();
      const operator = this.input[this.index];
      if (operator !== "*" && operator !== "/") {
        return value;
      }
      this.index += 1;
      const right = this.parseFactor();
      if (operator === "/" && right === 0) {
        throw new Error("division by zero");
      }
      value = operator === "*" ? value * right : value / right;
    }
  }

  private parseFactor(): number {
    this.skipWhitespace();
    const character = this.input[this.index];
    if (character === "+" || character === "-") {
      this.index += 1;
      const value = this.parseFactor();
      return character === "+" ? value : -value;
    }
    if (character === "(") {
      this.index += 1;
      const value = this.parseExpression();
      this.skipWhitespace();
      if (this.input[this.index] !== ")") {
        throw new Error("missing closing parenthesis");
      }
      this.index += 1;
      return value;
    }

    const number = this.input.slice(this.index).match(/^(?:\d+(?:\.\d*)?|\.\d+)/)?.[0];
    if (!number) {
      throw new Error(`expected a number at position ${this.index}`);
    }
    this.index += number.length;
    return Number(number);
  }

  private skipWhitespace(): void {
    while (/\s/.test(this.input[this.index] ?? "")) {
      this.index += 1;
    }
  }
}

export const calculatorTool: ToolDefinition<CalculatorInput> = {
  name: "calculator",
  description: "计算只包含数字、括号和 + - * / 的算式。",
  parameters: {
    type: "object",
    properties: { expression: { type: "string", minLength: 1 } },
    required: ["expression"],
    additionalProperties: false,
  },
  execute: ({ expression }) => String(new ArithmeticParser(expression).parse()),
};

const weatherTable: Record<string, WeatherResult> = {
  北京: { city: "北京", condition: "晴", temperatureC: 26 },
  上海: { city: "上海", condition: "多云", temperatureC: 24 },
  广州: { city: "广州", condition: "小雨", temperatureC: 28 },
};

export const weatherTool: ToolDefinition<WeatherInput> = {
  name: "weather",
  description: "返回教学用的确定性天气数据，不访问网络。",
  parameters: {
    type: "object",
    properties: { city: { type: "string", minLength: 1 } },
    required: ["city"],
    additionalProperties: false,
  },
  execute: ({ city }) =>
    weatherTable[city] ?? { city, condition: "晴", temperatureC: 20 },
};

export function createDefaultToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(calculatorTool);
  registry.register(weatherTool);
  return registry;
}

export interface ToolLoopOptions {
  registry?: ToolRegistry;
  workspaceRoot?: string;
  requestId?: string;
  maxTurns?: number;
  onEvent?: (event: StreamEvent) => unknown | Promise<unknown>;
  signal?: AbortSignal;
}

export interface ToolLoopResult {
  messages: Message[];
  turns: number;
  stopReason: string;
}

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
  result: ToolExecutionResult,
): ToolMessage {
  const message: ToolMessage = {
    role: "tool",
    toolCallId: toolCall.id,
    content: result.content,
  };
  messages.push(message);
  return message;
}

export async function runToolAgentLoop(
  provider: ModelProvider,
  initialMessages: Message[],
  options: ToolLoopOptions = {},
): Promise<ToolLoopResult> {
  const messages = [...initialMessages];
  const registry = options.registry ?? createDefaultToolRegistry();
  const maxTurns = options.maxTurns ?? 10;
  if (!Number.isInteger(maxTurns) || maxTurns < 1) {
    throw new RangeError("maxTurns must be a positive integer");
  }
  const signal = options.signal ?? new AbortController().signal;
  const context: ToolExecutionContext = {
    workspaceRoot: options.workspaceRoot ?? process.cwd(),
    signal,
    requestId: options.requestId ?? "s03-request",
  };
  let turns = 0;

  while (turns < maxTurns && !signal.aborted) {
    turns += 1;
    let assistantContent = "";
    const toolCalls: ToolCall[] = [];
    let doneReason: string | undefined;

    try {
      for await (const event of provider.stream(
        { messages: [...messages], tools: registry.schemas() },
        signal,
      )) {
        if (signal.aborted) {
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
        if (signal.aborted) {
          break;
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        throw error;
      }
    }

    appendAssistantMessage(messages, assistantContent, toolCalls);
    if (signal.aborted) {
      return { messages, turns, stopReason: "aborted" };
    }

    if (toolCalls.length > 0 && !isTerminalReason(doneReason)) {
      for (const toolCall of toolCalls) {
        if (signal.aborted) {
          break;
        }
        let toolResult: ToolExecutionResult;
        try {
          toolResult = await registry.execute(
            toolCall.name,
            toolCall.arguments,
            context,
          );
        } catch (error) {
          if (!(error instanceof ToolError)) {
            throw error;
          }
          toolResult = { content: error.message, isError: true, error };
        }
        const toolMessage = appendToolMessage(messages, toolCall, toolResult);
        await options.onEvent?.({
          type: "tool-result",
          id: toolMessage.toolCallId,
          result: toolMessage.content,
          ...(toolResult.isError ? { isError: true } : {}),
        });
      }
      if (signal.aborted) {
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
    stopReason: signal.aborted ? "aborted" : "max-turns",
  };
}

function printUsage(): void {
  console.log(`S03 Tool Use

用法:
  npm run s03 -- --help
  npm run s03 -- "北京天气怎么样？"

本章展示 JSON Schema 参数校验、Tool Registry 分发、稳定 tool-call id 和有界工具循环。
--help 不读取 API Key，也不会发起网络请求。
`);
}

function loadDotEnv(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    printUsage();
    return;
  }

  loadDotEnv();
  const provider = new OpenAICompatibleProvider(loadEnv());
  const prompt = args.join(" ") || "请计算 2 + 2。";
  await runToolAgentLoop(provider, [{ role: "user", content: prompt }], {
    onEvent: (event) => {
      if (event.type === "text-delta") {
        process.stdout.write(event.text);
      } else if (event.type === "tool-call") {
        process.stdout.write(`\n[tool-call] ${event.id} ${event.name}\n`);
      } else if (event.type === "tool-result") {
        process.stdout.write(`[tool-result] ${event.id}: ${event.result}\n`);
      } else if (event.type === "done") {
        process.stdout.write("\n");
      }
    },
  });
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
